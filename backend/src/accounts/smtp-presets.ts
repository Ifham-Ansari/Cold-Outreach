import type { SmtpServer } from '../common/mailer.service.js';

export const PROVIDERS = ['gmail', 'zoho', 'custom'] as const;
export type Provider = (typeof PROVIDERS)[number];

/**
 * Servers tried in order when an account is added. Zoho uses smtppro.zoho.com
 * for company-domain (organization) mailboxes such as @brandwings.online and
 * smtp.zoho.com for personal ones, so both are tried and the working one saved.
 */
export const PROVIDER_SERVERS: Record<Exclude<Provider, 'custom'>, SmtpServer[]> = {
  gmail: [{ host: 'smtp.gmail.com', port: 465, secure: true }],
  zoho: [
    { host: 'smtppro.zoho.com', port: 465, secure: true },
    { host: 'smtp.zoho.com', port: 465, secure: true },
  ],
};
