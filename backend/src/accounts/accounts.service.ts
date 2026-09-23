import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { CryptoService } from '../common/crypto.service.js';
import { collection, type Doc } from '../common/database.js';
import {
  describeSmtpError,
  MailerService,
  type SmtpServer,
} from '../common/mailer.service.js';
import type { CreateAccountDto } from './dto/create-account.dto.js';
import { PROVIDER_SERVERS, type Provider } from './smtp-presets.js';

interface StoredAccount extends SmtpServer {
  id: string;
  provider: Provider;
  email: string;
  fromName: string;
  passwordEnc: string;
  createdAt: string;
  updatedAt: string;
}

export type PublicAccount = Omit<StoredAccount, 'passwordEnc'>;
export type AccountWithPassword = PublicAccount & { password: string };

@Injectable()
export class AccountsService {
  private readonly logger = new Logger('Accounts');

  constructor(
    private readonly crypto: CryptoService,
    private readonly mailer: MailerService,
  ) {}

  private get accounts() {
    return collection<StoredAccount>('accounts');
  }

  async list(): Promise<PublicAccount[]> {
    const accounts = await this.accounts.find().sort({ createdAt: 1 }).toArray();
    return accounts.map(toPublic);
  }

  async get(id: string): Promise<PublicAccount> {
    return toPublic(await this.find(id));
  }

  async getWithPassword(id: string): Promise<AccountWithPassword> {
    const account = await this.find(id);
    return { ...toPublic(account), password: this.crypto.decrypt(account.passwordEnc) };
  }

  /** Logs in to the SMTP server first, and only saves credentials that work. */
  async save(dto: CreateAccountDto): Promise<PublicAccount> {
    const email = dto.email.trim().toLowerCase();
    // Google shows App Passwords as "abcd efgh ijkl mnop"; the spaces are not part of it.
    const password =
      dto.provider === 'gmail' ? dto.password.replace(/\s+/g, '') : dto.password;

    const candidates =
      dto.provider === 'custom'
        ? [customServer(dto)]
        : PROVIDER_SERVERS[dto.provider];
    const server = await this.findWorkingServer(candidates, email, password);

    const now = new Date().toISOString();
    const existing = await this.accounts.findOne({ email });
    const id = existing?.id ?? randomUUID();
    const record: Doc<StoredAccount> = {
      _id: id,
      id,
      provider: dto.provider,
      email,
      fromName: dto.fromName.trim(),
      ...server,
      passwordEnc: this.crypto.encrypt(password),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    await this.accounts.replaceOne({ _id: id }, record, { upsert: true });
    this.logger.log(`Sender ${email} ${existing ? 'updated' : 'added'} (${server.host}:${server.port})`);
    return toPublic(record);
  }

  async verify(id: string): Promise<void> {
    const account = await this.getWithPassword(id);
    try {
      await this.mailer.verify(account);
      this.logger.log(`Sender ${account.email}: SMTP login OK`);
    } catch (err) {
      this.logger.warn(`Sender ${account.email}: SMTP login failed: ${describeSmtpError(err)}`);
      throw new BadRequestException(describeSmtpError(err));
    }
  }

  async remove(id: string): Promise<void> {
    const { deletedCount } = await this.accounts.deleteOne({ _id: id });
    if (!deletedCount) throw new NotFoundException('Sender account not found');
    this.logger.log(`Sender ${id} removed`);
  }

  private async find(id: string): Promise<Doc<StoredAccount>> {
    const account = await this.accounts.findOne({ _id: id });
    if (!account) throw new NotFoundException('Sender account not found');
    return account;
  }

  private async findWorkingServer(
    candidates: SmtpServer[],
    email: string,
    password: string,
  ): Promise<SmtpServer> {
    const errors: unknown[] = [];
    for (const server of candidates) {
      try {
        await this.mailer.verify({ ...server, email, password });
        return server;
      } catch (err) {
        errors.push(err);
      }
    }
    // A login rejection explains more than a connection error from a fallback host.
    const best =
      errors.find((e) => (e as { code?: string }).code === 'EAUTH') ?? errors[0];
    this.logger.warn(`Sender ${email}: could not log in to any SMTP server: ${describeSmtpError(best)}`);
    throw new BadRequestException(describeSmtpError(best));
  }
}

function customServer(dto: CreateAccountDto): SmtpServer {
  const port = dto.port ?? 465;
  return { host: dto.host!.trim(), port, secure: dto.secure ?? port === 465 };
}

function toPublic({ _id: _omitId, passwordEnc: _omit, ...account }: Doc<StoredAccount>): PublicAccount {
  return account;
}
