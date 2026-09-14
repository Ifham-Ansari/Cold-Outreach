import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { SendMailOptions, Transporter } from 'nodemailer';
import { AccountsService, type AccountWithPassword } from '../accounts/accounts.service.js';
import { type Attachment, AttachmentsService } from '../attachments/attachments.service.js';
import { readJsonFile, writeJsonFile } from '../common/json-file.js';
import { describeSmtpError, isFatalSmtpError, MailerService } from '../common/mailer.service.js';
import { DATA_DIR } from '../common/paths.js';
import { type ContactRow, ContactsService, type PlannedRow } from '../contacts/contacts.service.js';
import type { CreateCampaignDto, TestEmailDto } from './dto/create-campaign.dto.js';
import { renderTemplate, type TemplateContact, textToHtml } from './template.js';

export type CampaignStatus = 'running' | 'completed' | 'cancelled' | 'stopped' | 'interrupted';

export interface CampaignLogEntry {
  row: number;
  email: string;
  businessName: string;
  result: 'sent' | 'failed' | 'skipped';
  message: string | null;
  at: string;
}

export interface Campaign {
  id: string;
  accountId: string;
  accountEmail: string;
  listId: string;
  listName: string;
  fromRow: number;
  toRow: number;
  subject: string;
  body: string;
  attachmentId: string | null;
  attachmentName: string | null;
  delaySeconds: number;
  skipAlreadySent: boolean;
  status: CampaignStatus;
  total: number;
  toSend: number;
  sent: number;
  failed: number;
  skipped: number;
  currentRow: number | null;
  nextSendAt: string | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  log: CampaignLogEntry[];
}

const MAX_CONSECUTIVE_FAILURES = 5;
const LOG_ENTRIES_RETURNED = 200;

@Injectable()
export class CampaignsService implements OnModuleInit {
  private readonly file = join(DATA_DIR, 'campaigns.json');
  private campaigns: Campaign[] = [];
  private readonly cancelRequested = new Set<string>();
  private readonly wakeSleeper = new Map<string, () => void>();
  private saveTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly accounts: AccountsService,
    private readonly contacts: ContactsService,
    private readonly attachments: AttachmentsService,
    private readonly mailer: MailerService,
  ) {}

  async onModuleInit() {
    this.campaigns = await readJsonFile<Campaign[]>(this.file, []);
    const orphaned = this.campaigns.filter((c) => c.status === 'running');
    for (const campaign of orphaned) {
      campaign.status = 'interrupted';
      campaign.currentRow = null;
      campaign.nextSendAt = null;
      campaign.finishedAt ??= new Date().toISOString();
      campaign.error =
        'The server stopped while this campaign was running. Start it again with the same rows — rows already emailed are skipped.';
    }
    if (orphaned.length) await this.save();
  }

  list(): Omit<Campaign, 'log'>[] {
    return [...this.campaigns]
      .reverse()
      .map(({ log: _log, ...campaign }) => campaign);
  }

  get(id: string): Campaign {
    const campaign = this.find(id);
    return { ...campaign, log: campaign.log.slice(-LOG_ENTRIES_RETURNED) };
  }

  start(dto: CreateCampaignDto): Campaign {
    const account = this.accounts.get(dto.accountId);
    const list = this.contacts.get(dto.listId);
    const attachment = dto.attachmentId ? this.attachments.get(dto.attachmentId) : null;

    if (this.campaigns.some((c) => c.status === 'running' && c.accountId === account.id)) {
      throw new ConflictException(
        `${account.email} is already sending a campaign. Wait for it to finish or cancel it first.`,
      );
    }

    const plan = this.contacts.planRange(list.id, dto.fromRow, dto.toRow, dto.skipAlreadySent);
    const toSend = plan.filter((p) => p.action === 'send').length;
    if (toSend === 0) {
      throw new BadRequestException(
        'Nothing to send in this range: every row is invalid, a duplicate, or already emailed.',
      );
    }

    const campaign: Campaign = {
      id: randomUUID(),
      accountId: account.id,
      accountEmail: account.email,
      listId: list.id,
      listName: list.fileName,
      fromRow: dto.fromRow,
      toRow: dto.toRow,
      subject: dto.subject,
      body: dto.body,
      attachmentId: attachment?.id ?? null,
      attachmentName: attachment?.originalName ?? null,
      delaySeconds: dto.delaySeconds,
      skipAlreadySent: dto.skipAlreadySent,
      status: 'running',
      total: plan.length,
      toSend,
      sent: 0,
      failed: 0,
      skipped: 0,
      currentRow: null,
      nextSendAt: null,
      error: null,
      createdAt: new Date().toISOString(),
      finishedAt: null,
      log: [],
    };
    this.campaigns.push(campaign);
    void this.run(campaign, plan);
    return this.get(campaign.id);
  }

  cancel(id: string): Campaign {
    const campaign = this.find(id);
    if (campaign.status !== 'running') {
      throw new BadRequestException('This campaign is not running.');
    }
    this.cancelRequested.add(id);
    this.wakeSleeper.get(id)?.();
    return this.get(id);
  }

  async sendTest(dto: TestEmailDto) {
    const account = this.accounts.getWithPassword(dto.accountId);
    const attachment = dto.attachmentId ? this.attachments.get(dto.attachmentId) : null;
    const sample: TemplateContact = {
      businessName: 'Sample Business',
      location: 'Sample City',
      email: dto.to,
    };

    const transporter = this.mailer.createTransport(account);
    try {
      const info = await transporter.sendMail(
        this.buildMessage(account, sample, dto.subject, dto.body, attachment),
      );
      return { ok: true, messageId: info.messageId as string };
    } catch (err) {
      throw new BadRequestException(describeSmtpError(err));
    } finally {
      transporter.close();
    }
  }

  private async run(campaign: Campaign, plan: PlannedRow[]) {
    let transporter: Transporter | null = null;
    let consecutiveFailures = 0;
    let attempted = false;

    try {
      const account = this.accounts.getWithPassword(campaign.accountId);
      const attachment = campaign.attachmentId ? this.attachments.get(campaign.attachmentId) : null;
      transporter = this.mailer.createTransport(account);

      for (const step of plan) {
        if (this.cancelRequested.has(campaign.id)) break;
        const contact = step.contact;

        if (step.action === 'skip' || (campaign.skipAlreadySent && contact.status === 'sent')) {
          this.record(campaign, contact, 'skipped', step.reason ?? 'Already emailed');
          continue;
        }

        if (attempted) {
          await this.pause(campaign);
          if (this.cancelRequested.has(campaign.id)) break;
        }
        attempted = true;
        campaign.currentRow = contact.row;

        try {
          await transporter.sendMail(
            this.buildMessage(account, contact, campaign.subject, campaign.body, attachment),
          );
          consecutiveFailures = 0;
          await this.contacts.updateRow(campaign.listId, contact.row, {
            status: 'sent',
            lastAttemptAt: new Date().toISOString(),
            error: null,
          });
          this.record(campaign, contact, 'sent', null);
        } catch (err) {
          consecutiveFailures++;
          const message = describeSmtpError(err);
          await this.contacts.updateRow(campaign.listId, contact.row, {
            status: contact.status === 'sent' ? 'sent' : 'failed',
            lastAttemptAt: new Date().toISOString(),
            error: message,
          });
          this.record(campaign, contact, 'failed', message);

          const fatal = isFatalSmtpError(err);
          if (fatal || consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
            campaign.status = 'stopped';
            campaign.error = fatal
              ? `Stopped: ${message}`
              : `Stopped after ${consecutiveFailures} failed emails in a row. Last error: ${message}`;
            break;
          }
        }
      }

      if (campaign.status === 'running') {
        campaign.status = this.cancelRequested.has(campaign.id) ? 'cancelled' : 'completed';
      }
    } catch (err) {
      campaign.status = 'stopped';
      campaign.error = `Stopped: ${(err as Error).message}`;
    } finally {
      transporter?.close();
      this.cancelRequested.delete(campaign.id);
      campaign.currentRow = null;
      campaign.nextSendAt = null;
      campaign.finishedAt = new Date().toISOString();
      await this.save();
    }
  }

  private buildMessage(
    account: AccountWithPassword,
    contact: TemplateContact,
    subject: string,
    body: string,
    attachment: Attachment | null,
  ): SendMailOptions {
    const text = renderTemplate(body, contact);
    return {
      from: account.fromName ? { name: account.fromName, address: account.email } : account.email,
      to: contact.email,
      subject: renderTemplate(subject, contact).replace(/\s*\r?\n\s*/g, ' ').trim(),
      text,
      html: textToHtml(text),
      attachments: attachment
        ? [
            {
              filename: attachment.originalName,
              path: this.attachments.filePath(attachment),
              contentType: attachment.mimeType,
            },
          ]
        : [],
    };
  }

  /** Waits the configured delay ±20% (so sends aren't perfectly regular); cancel wakes it early. */
  private pause(campaign: Campaign): Promise<void> {
    const ms = campaign.delaySeconds * 1000 * (0.8 + Math.random() * 0.4);
    campaign.nextSendAt = new Date(Date.now() + ms).toISOString();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.wakeSleeper.delete(campaign.id);
        campaign.nextSendAt = null;
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.wakeSleeper.set(campaign.id, done);
    });
  }

  private record(
    campaign: Campaign,
    contact: ContactRow,
    result: CampaignLogEntry['result'],
    message: string | null,
  ) {
    campaign[result === 'sent' ? 'sent' : result === 'failed' ? 'failed' : 'skipped']++;
    campaign.log.push({
      row: contact.row,
      email: contact.email,
      businessName: contact.businessName,
      result,
      message,
      at: new Date().toISOString(),
    });
    this.scheduleSave();
  }

  private find(id: string): Campaign {
    const campaign = this.campaigns.find((c) => c.id === id);
    if (!campaign) throw new NotFoundException('Campaign not found');
    return campaign;
  }

  private scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.save();
    }, 1000);
  }

  private save() {
    return writeJsonFile(this.file, this.campaigns);
  }
}
