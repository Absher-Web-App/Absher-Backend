import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import nodemailer, { type Transporter } from 'nodemailer';
import { smtpConfig } from './notifications.config.js';

export const MAILER = Symbol('MAILER');
export const MAILPIT_MAILER = Symbol('MAILPIT_MAILER');

const DEMO_DOMAINS = [
  'absher.sy',
  'example.com',
  'example.org',
  'example.net',
  'localhost',
];

const DEMO_TLDS = ['.test', '.example', '.invalid', '.localhost', '.local'];

/**
 * Returns true when an email belongs to seeded/demo/reserved test domains
 * so non-production `MAIL_MODE=auto` can route it to Mailpit instead of bouncing.
 */
export function isDemoOrTestRecipient(email: string): boolean {
  const atIndex = email.lastIndexOf('@');
  if (atIndex === -1) return false;
  const domain = email
    .slice(atIndex + 1)
    .trim()
    .toLowerCase();
  if (!domain) return false;
  if (
    DEMO_DOMAINS.some((demo) => domain === demo || domain.endsWith(`.${demo}`))
  ) {
    return true;
  }
  return DEMO_TLDS.some((tld) => domain.endsWith(tld));
}

export type MailTransportOptions = {
  host: string;
  port: number;
  user?: string;
  password?: string;
  from?: string;
  isProduction: boolean;
};

export function createMailTransport(config: MailTransportOptions): Transporter {
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.port === 465,
    // Plaintext is allowed only for local mail servers such as Mailpit:
    // unauthenticated and outside production. Port 465 already uses TLS.
    requireTLS:
      config.port !== 465 && (config.isProduction || Boolean(config.user)),
    ...(config.user
      ? { auth: { user: config.user, pass: config.password } }
      : {}),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
  });
}

export function createMailpitTransport(
  config: Pick<
    ConfigType<typeof smtpConfig>,
    'isProduction' | 'mailpitHost' | 'mailpitPort'
  >,
): Transporter | null {
  if (config.isProduction) return null;
  return createMailTransport({
    host: config.mailpitHost,
    port: config.mailpitPort,
    isProduction: false,
  });
}

@Injectable()
export class MailerService implements OnApplicationShutdown {
  private readonly logger = new Logger(MailerService.name);

  constructor(
    @Inject(MAILER) private readonly transport: Transporter,
    @Inject(smtpConfig.KEY)
    private readonly config: ConfigType<typeof smtpConfig>,
    @Optional()
    @Inject(MAILPIT_MAILER)
    private readonly mailpitTransport: Transporter | null = null,
  ) {}

  private selectTransport(to: string): {
    transport: Transporter;
    via: 'smtp' | 'mailpit';
  } {
    if (
      this.config.isProduction ||
      this.config.mode === 'smtp' ||
      !this.mailpitTransport
    ) {
      return { transport: this.transport, via: 'smtp' };
    }
    if (this.config.mode === 'mailpit' || isDemoOrTestRecipient(to)) {
      return { transport: this.mailpitTransport, via: 'mailpit' };
    }
    return { transport: this.transport, via: 'smtp' };
  }

  async send(
    to: string,
    subject: string,
    text: string,
    html?: string,
  ): Promise<void> {
    const { transport, via } = this.selectTransport(to);
    this.logger.log(`Delivering "${subject}" to ${to} via ${via}`);
    await transport.sendMail({
      from: this.config.from,
      to,
      subject,
      text,
      ...(html ? { html } : {}),
    });
  }

  onApplicationShutdown(): void {
    this.transport.close();
    this.mailpitTransport?.close();
  }
}
