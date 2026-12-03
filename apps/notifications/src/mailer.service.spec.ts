import { createServer, type AddressInfo, type Server } from 'node:net';
import type { Transporter } from 'nodemailer';
import {
  createMailpitTransport,
  createMailTransport,
  isDemoOrTestRecipient,
  MailerService,
} from './mailer.service.js';
import {
  type MailMode,
  notificationsEnv,
  smtpConfig,
} from './notifications.config.js';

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

  it('defaults MAIL_MODE to auto and rejects unknown modes', () => {
    const defaults = notificationsEnv.validate(env);
    expect(defaults.error).toBeUndefined();
    expect(defaults.value.MAIL_MODE).toBe('auto');

    expect(
      notificationsEnv.validate({ ...env, MAIL_MODE: 'mailpit' }).error,
    ).toBeUndefined();
    expect(
      notificationsEnv.validate({ ...env, MAIL_MODE: 'invalid' }).error,
    ).toBeDefined();
  });
});

describe('isDemoOrTestRecipient', () => {
  it.each([
    ['client@absher.sy', true],
    ['admin@ABSHER.SY', true],
    ['user@example.com', true],
    ['worker@123.example.test', true],
    ['qa@service.local', true],
    ['ahmadmyhome@gmail.com', false],
    ['user@absher.sy.realcompany.com', false],
  ])('classifies %s -> %s', (email, expected) => {
    expect(isDemoOrTestRecipient(email)).toBe(expected);
  });
});

describe('MailerService routing', () => {
  const makeTransport = () =>
    ({
      sendMail: vi.fn().mockResolvedValue({ messageId: '1' }),
      close: vi.fn(),
    }) as unknown as Transporter & {
      sendMail: ReturnType<typeof vi.fn>;
      close: ReturnType<typeof vi.fn>;
    };

  const makeService = (overrides: {
    isProduction?: boolean;
    mode?: MailMode;
  }) => {
    const smtp = makeTransport();
    const mailpit = makeTransport();
    const config = {
      isProduction: overrides.isProduction ?? false,
      mode: overrides.mode ?? ('auto' as MailMode),
      host: 'smtp.gmail.com',
      port: 587,
      user: 'absher.main@gmail.com',
      password: 'secret',
      from: 'absher.main@gmail.com',
      mailpitHost: 'mailpit',
      mailpitPort: 1025,
    };
    const service = new MailerService(
      smtp,
      config,
      createMailpitTransport(config) ? mailpit : null,
    );
    return { service, smtp, mailpit };
  };

  it('routes demo domains to Mailpit and real addresses to SMTP in auto mode', async () => {
    const { service, smtp, mailpit } = makeService({ mode: 'auto' });

    await service.send('client@absher.sy', 'Hi', 'Body');
    await service.send('ahmadmyhome@gmail.com', 'Hi', 'Body');

    expect(mailpit.sendMail).toHaveBeenCalledTimes(1);
    expect(mailpit.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'client@absher.sy' }),
    );
    expect(smtp.sendMail).toHaveBeenCalledTimes(1);
    expect(smtp.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'ahmadmyhome@gmail.com' }),
    );
  });

  it('forces all addresses to Mailpit when MAIL_MODE=mailpit', async () => {
    const { service, smtp, mailpit } = makeService({ mode: 'mailpit' });

    await service.send('ahmadmyhome@gmail.com', 'Hi', 'Body');

    expect(mailpit.sendMail).toHaveBeenCalledTimes(1);
    expect(smtp.sendMail).not.toHaveBeenCalled();
  });

  it('forces all addresses to SMTP when MAIL_MODE=smtp or in production', async () => {
    const smtpMode = makeService({ mode: 'smtp' });
    await smtpMode.service.send('client@absher.sy', 'Hi', 'Body');
    expect(smtpMode.smtp.sendMail).toHaveBeenCalledTimes(1);
    expect(smtpMode.mailpit.sendMail).not.toHaveBeenCalled();

    const prod = makeService({ isProduction: true, mode: 'mailpit' });
    await prod.service.send('client@absher.sy', 'Hi', 'Body');
    expect(prod.smtp.sendMail).toHaveBeenCalledTimes(1);
    expect(prod.mailpit.sendMail).not.toHaveBeenCalled();
  });
});
