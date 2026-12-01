import { createServer, type AddressInfo, type Server } from 'node:net';
import { createMailTransport } from './mailer.service.js';
import { notificationsEnv, smtpConfig } from './notifications.config.js';

describe('createMailTransport', () => {
  let server: Server;
  let port: number;
  let commands: string[];

  // An SMTP server that never offers STARTTLS, as after a stripping attack.
  beforeEach(async () => {
    commands = [];
    server = createServer((socket) => {
      let inData = false;
      let buffer = '';
      socket.on('error', () => undefined);
      socket.write('220 test.local ESMTP\r\n');
      socket.on('data', (chunk) => {
        buffer += chunk.toString();
        const lines = buffer.split('\r\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (inData) {
            if (line === '.') {
              inData = false;
              socket.write('250 Accepted\r\n');
            }
            continue;
          }
          const command = line.split(' ')[0]!.toUpperCase();
          commands.push(command);
          if (command === 'EHLO') {
            socket.write('250-test.local\r\n250 AUTH PLAIN LOGIN\r\n');
          } else if (command === 'STARTTLS') {
            socket.write('502 Not supported\r\n');
          } else if (command === 'AUTH') {
            socket.write('235 Authenticated\r\n');
          } else if (command === 'DATA') {
            inData = true;
            socket.write('354 Continue\r\n');
          } else if (command === 'QUIT') {
            socket.end('221 Bye\r\n');
          } else {
            socket.write('250 OK\r\n');
          }
        }
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    port = (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  const send = async (options: { isProduction: boolean; user?: string }) => {
    const transport = createMailTransport({
      host: '127.0.0.1',
      port,
      user: options.user,
      password: options.user ? 'secret' : undefined,
      from: 'from@example.test',
      isProduction: options.isProduction,
    });
    try {
      await transport.sendMail({
        from: 'from@example.test',
        to: 'to@example.test',
        subject: 'Test',
        text: 'Private text',
      });
    } finally {
      transport.close();
    }
  };

  it.each([
    { isProduction: false, user: 'mailer' },
    { isProduction: true, user: 'mailer' },
    { isProduction: true, user: undefined },
  ])(
    'sends no credentials or message without TLS: %o',
    async ({ isProduction, user }) => {
      await expect(send({ isProduction, user })).rejects.toThrow();
      expect(commands).toContain('STARTTLS');
      expect(commands).not.toContain('AUTH');
      expect(commands).not.toContain('MAIL');
      expect(commands).not.toContain('DATA');
    },
  );

  it('allows unauthenticated plaintext outside production (Mailpit)', async () => {
    await send({ isProduction: false });
    expect(commands).toContain('DATA');
  });
});

describe('smtpConfig', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ['production', true],
    ['development', false],
  ])('sets isProduction for NODE_ENV=%s', (nodeEnv, expected) => {
    vi.stubEnv('NODE_ENV', nodeEnv);
    expect(smtpConfig().isProduction).toBe(expected);
  });
});

describe('notificationsEnv', () => {
  const env = {
    NOTIFICATIONS_DATABASE_URL: 'postgresql://user:pass@db/notifications_db',
    REDIS_URL: 'redis://localhost:6379',
    JWT_SECRET: '0123456789abcdef',
    SMTP_HOST: 'localhost',
    MAIL_FROM: 'from@example.test',
  };

  it('validates the DATABASE_SSL settings', () => {
    const valid = notificationsEnv.validate({
      ...env,
      DATABASE_SSL: 'True',
      DATABASE_SSL_REJECT_UNAUTHORIZED: 'true',
      DATABASE_SSL_CA: 'pem',
    });
    expect(valid.error).toBeUndefined();
    expect(valid.value.DATABASE_SSL).toBe(true);
    expect(
      notificationsEnv.validate({ ...env, DATABASE_SSL: 'require' }).error,
    ).toBeDefined();
  });
});
