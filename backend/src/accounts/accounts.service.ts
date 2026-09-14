import {
  BadRequestException,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { CryptoService } from '../common/crypto.service.js';
import { readJsonFile, writeJsonFile } from '../common/json-file.js';
import {
  describeSmtpError,
  MailerService,
  type SmtpServer,
} from '../common/mailer.service.js';
import { DATA_DIR } from '../common/paths.js';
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
export class AccountsService implements OnModuleInit {
  private readonly file = join(DATA_DIR, 'accounts.json');
  private accounts: StoredAccount[] = [];

  constructor(
    private readonly crypto: CryptoService,
    private readonly mailer: MailerService,
  ) {}

  async onModuleInit() {
    this.accounts = await readJsonFile<StoredAccount[]>(this.file, []);
  }

  list(): PublicAccount[] {
    return this.accounts.map(toPublic);
  }

  get(id: string): PublicAccount {
    return toPublic(this.find(id));
  }

  getWithPassword(id: string): AccountWithPassword {
    const account = this.find(id);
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
    const existing = this.accounts.find((a) => a.email === email);
    const record: StoredAccount = {
      id: existing?.id ?? randomUUID(),
      provider: dto.provider,
      email,
      fromName: dto.fromName?.trim() ?? '',
      ...server,
      passwordEnc: this.crypto.encrypt(password),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    this.accounts = existing
      ? this.accounts.map((a) => (a.id === existing.id ? record : a))
      : [...this.accounts, record];
    await writeJsonFile(this.file, this.accounts);
    return toPublic(record);
  }

  async verify(id: string): Promise<void> {
    const account = this.getWithPassword(id);
    try {
      await this.mailer.verify(account);
    } catch (err) {
      throw new BadRequestException(describeSmtpError(err));
    }
  }

  async remove(id: string): Promise<void> {
    this.find(id);
    this.accounts = this.accounts.filter((a) => a.id !== id);
    await writeJsonFile(this.file, this.accounts);
  }

  private find(id: string): StoredAccount {
    const account = this.accounts.find((a) => a.id === id);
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
    throw new BadRequestException(describeSmtpError(best));
  }
}

function customServer(dto: CreateAccountDto): SmtpServer {
  const port = dto.port ?? 465;
  return { host: dto.host!.trim(), port, secure: dto.secure ?? port === 465 };
}

function toPublic({ passwordEnc: _omit, ...account }: StoredAccount): PublicAccount {
  return account;
}
