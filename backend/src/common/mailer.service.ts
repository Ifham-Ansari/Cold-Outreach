import { Injectable } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';

export interface SmtpServer {
  host: string;
  port: number;
  secure: boolean;
}

export interface SmtpCredentials extends SmtpServer {
  email: string;
  password: string;
}

@Injectable()
export class MailerService {
  /**
   * With `pool`, one connection is opened and logged in to once, then reused for
   * every email sent through the transporter until it is closed. Without it,
   * each email connects and logs in again.
   */
  createTransport(credentials: SmtpCredentials, { pool = false }: { pool?: boolean } = {}): Transporter {
    const options = {
      host: credentials.host,
      port: credentials.port,
      secure: credentials.secure,
      auth: { user: credentials.email, pass: credentials.password },
      connectionTimeout: 20_000,
      greetingTimeout: 20_000,
      // A 10–15 MB video attachment can take a while to upload on a slow line.
      socketTimeout: 5 * 60_000,
    };
    return pool ? nodemailer.createTransport({ ...options, pool: true, maxConnections: 1 }) : nodemailer.createTransport(options);
  }

  async verify(credentials: SmtpCredentials): Promise<void> {
    const transporter = this.createTransport(credentials);
    try {
      await transporter.verify();
    } finally {
      transporter.close();
    }
  }
}

interface SmtpError {
  code?: string;
  responseCode?: number;
  response?: string;
  message?: string;
}

export function describeSmtpError(err: unknown): string {
  const e = (err ?? {}) as SmtpError;
  if (e.code === 'EAUTH') {
    return `The mail server rejected the login (${e.response ?? e.message}). Gmail needs a 16-character App Password; Zoho needs your password, or an app-specific password if two-factor login is on.`;
  }
  if (e.code === 'ETIMEDOUT' || e.code === 'ECONNECTION' || e.code === 'ESOCKET') {
    return `Could not reach the mail server: ${e.message}`;
  }
  if (e.code === 'ENOENT') {
    return 'The attachment file is missing on the server. Upload it again.';
  }
  return e.response ?? e.message ?? String(err);
}

/**
 * Errors that will hit every following email too (bad login, daily quota,
 * account blocked), so the campaign should stop instead of burning the list.
 */
export function isFatalSmtpError(err: unknown): boolean {
  const e = (err ?? {}) as SmtpError;
  // EENVELOPE = this one recipient was rejected; the next may be fine.
  if (e.code === 'EENVELOPE') return false;
  if (e.code === 'EAUTH' || e.code === 'ENOENT') return true;
  if (e.responseCode === 421) return true;
  return /quota|limit exceeded|rate limit|too many|blocked|unusual/i.test(
    `${e.response ?? ''} ${e.message ?? ''}`,
  );
}
