import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import nodemailer, { type Transporter } from 'nodemailer';
import { smtpConfig } from './notifications.config.js';

export const MAILER = Symbol('MAILER');

export function createMailTransport(
  config: ConfigType<typeof smtpConfig>,
): Transporter {
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.port === 465,
    ...(config.user
      ? { auth: { user: config.user, pass: config.password } }
      : {}),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
  });
}

@Injectable()
export class MailerService implements OnApplicationShutdown {
  constructor(
    @Inject(MAILER) private readonly transport: Transporter,
    @Inject(smtpConfig.KEY)
    private readonly config: ConfigType<typeof smtpConfig>,
  ) {}

  async send(to: string, subject: string, text: string): Promise<void> {
    await this.transport.sendMail({
      from: this.config.from,
      to,
      subject,
      text,
    });
  }

  onApplicationShutdown(): void {
    this.transport.close();
  }
}
