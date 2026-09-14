import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { SendMailOptions, Transporter } from 'nodemailer';
import { AccountsService, type AccountWithPassword } from '../accounts/accounts.service.js';
import { type AttachmentFile, AttachmentsService } from '../attachments/attachments.service.js';
import { collection, type Doc, withoutMongoId } from '../common/database.js';
import { describeSmtpError, isFatalSmtpError, MailerService } from '../common/mailer.service.js';
import { type ContactRow, ContactsService, planRange } from '../contacts/contacts.service.js';
import type { CreateCampaignDto, TestEmailDto } from './dto/create-campaign.dto.js';
import { renderTemplate, type TemplateContact, textToHtml } from './template.js';

/** `interrupted` only appears on campaigns imported from the old file-based version. */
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
  cancelRequested: boolean;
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

interface StoredCampaign extends Campaign {
  /** Every row of the range in order, with the reason it is skipped (decided when the campaign starts). */
  queue: { row: number; skipReason: string | null }[];
  /** Index into `queue` of the next row to process. */
  position: number;
  consecutiveFailures: number;
  /** Set while a request is sending this campaign, so two requests never send it at once. */
  leaseUntil: string | null;
}

export interface RunResult {
  campaign: Campaign;
  /** How long the browser waits before calling run again. */
  retryAfterMs: number;
}

/*
 * Vercel Functions on the Hobby plan are stopped after 300 seconds, but a
 * campaign of 50 emails with a 6-second pause takes 6–8 minutes. So the
 * campaign is sent in runs: the browser calls POST /campaigns/:id/run, which
 * sends emails for at most WORK_BUDGET_MS, saves its place after every email,
 * and returns. The browser then calls it again until the campaign finishes.
 *
 * Worst case for one run: 180 s budget + one 90 s send + database writes < 300 s.
 */
const WORK_BUDGET_MS = 180_000;
const SEND_TIMEOUT_MS = 90_000;
/** Longer than the 300 s platform limit, so a run that was killed frees the campaign soon after. */
const LEASE_MS = 320_000;
const BUSY_RETRY_MS = 10_000;
const MAX_CONSECUTIVE_FAILURES = 5;
const LOG_ENTRIES_RETURNED = 200;
const HIDDEN_FIELDS = { queue: 0, position: 0, consecutiveFailures: 0, leaseUntil: 0 } as const;

@Injectable()
export class CampaignsService {
  constructor(
    private readonly accounts: AccountsService,
    private readonly contacts: ContactsService,
    private readonly attachments: AttachmentsService,
    private readonly mailer: MailerService,
  ) {}

  private get campaigns() {
    return collection<StoredCampaign>('campaigns');
  }

  async list(): Promise<Omit<Campaign, 'log'>[]> {
    const campaigns = await this.campaigns
      .find({}, { projection: { ...HIDDEN_FIELDS, log: 0 } })
      .sort({ createdAt: -1 })
      .limit(50)
      .toArray();
    return campaigns.map(withoutMongoId);
  }

  async get(id: string): Promise<Campaign> {
    const campaign = await this.campaigns.findOne(
      { _id: id },
      { projection: { ...HIDDEN_FIELDS, log: { $slice: -LOG_ENTRIES_RETURNED } } },
    );
    if (!campaign) throw new NotFoundException('Campaign not found');
    return withoutMongoId(campaign);
  }

  async start(dto: CreateCampaignDto): Promise<Campaign> {
    const account = await this.accounts.get(dto.accountId);
    const list = await this.contacts.get(dto.listId);
    const attachment = dto.attachmentId ? await this.attachments.get(dto.attachmentId) : null;

    if (await this.campaigns.findOne({ status: 'running', accountId: account.id }, { projection: { _id: 1 } })) {
      throw new ConflictException(
        `${account.email} is already sending a campaign. Wait for it to finish or cancel it first.`,
      );
    }

    const plan = planRange(list, dto.fromRow, dto.toRow, dto.skipAlreadySent);
    const toSend = plan.filter((p) => p.action === 'send').length;
    if (toSend === 0) {
      throw new BadRequestException(
        'Nothing to send in this range: every row is invalid, a duplicate, or already emailed.',
      );
    }

    const id = randomUUID();
    await this.campaigns.insertOne({
      _id: id,
      id,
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
      cancelRequested: false,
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
      queue: plan.map((p) => ({ row: p.contact.row, skipReason: p.reason })),
      position: 0,
      consecutiveFailures: 0,
      leaseUntil: null,
    });
    return this.get(id);
  }

  /** Sends the next emails of a running campaign for up to WORK_BUDGET_MS. */
  async run(id: string): Promise<RunResult> {
    const startedAt = Date.now();
    const current = await this.find(id);
    if (current.status !== 'running') return { campaign: await this.get(id), retryAfterMs: 0 };
    if (isLeased(current, startedAt)) return { campaign: await this.get(id), retryAfterMs: BUSY_RETRY_MS };

    const leaseUntil = new Date(startedAt + LEASE_MS).toISOString();
    const campaign = await this.campaigns.findOneAndUpdate(
      { _id: id, status: 'running', leaseUntil: current.leaseUntil },
      { $set: { leaseUntil } },
      { returnDocument: 'after' },
    );
    // Another request claimed it between the read and the update.
    if (!campaign) return { campaign: await this.get(id), retryAfterMs: BUSY_RETRY_MS };

    try {
      await this.sendBatch(campaign, startedAt + WORK_BUDGET_MS);
    } finally {
      await this.campaigns.updateOne({ _id: id, leaseUntil }, { $set: { leaseUntil: null, currentRow: null } });
    }

    const after = await this.get(id);
    const untilNextSend = after.nextSendAt ? Date.parse(after.nextSendAt) - Date.now() : 0;
    // Long pauses are mostly waited out in the browser; the next run waits out the rest.
    const retryAfterMs = after.status === 'running' ? Math.max(0, untilNextSend - WORK_BUDGET_MS / 2) : 0;
    return { campaign: after, retryAfterMs };
  }

  async cancel(id: string): Promise<Campaign> {
    const { matchedCount } = await this.campaigns.updateOne(
      { _id: id, status: 'running' },
      { $set: { cancelRequested: true } },
    );
    if (!matchedCount) {
      await this.find(id);
      throw new BadRequestException('This campaign is not running.');
    }
    // A run in progress stops before its next email. If nothing is sending
    // right now (for example the page was closed), finish the campaign here.
    const campaign = await this.find(id);
    if (!isLeased(campaign, Date.now())) {
      await this.finish(campaign, 'cancelled', null, { leaseUntil: campaign.leaseUntil });
    }
    return this.get(id);
  }

  async sendTest(dto: TestEmailDto) {
    const account = await this.accounts.getWithPassword(dto.accountId);
    const attachment = dto.attachmentId
      ? await this.attachments.file(await this.attachments.get(dto.attachmentId))
      : null;
    const sample: TemplateContact = {
      businessName: 'Sample Business',
      location: 'Sample City',
      email: dto.to,
    };

    const transporter = this.mailer.createTransport(account);
    try {
      const info = await withTimeout(
        transporter.sendMail(this.buildMessage(account, sample, dto.subject, dto.body, attachment)),
        SEND_TIMEOUT_MS,
      );
      return { ok: true, messageId: info.messageId as string };
    } catch (err) {
      throw new BadRequestException(describeSmtpError(err));
    } finally {
      transporter.close();
    }
  }

  private async sendBatch(campaign: Doc<StoredCampaign>, deadline: number) {
    if (campaign.cancelRequested) return this.finish(campaign, 'cancelled');

    let transporter: Transporter | null = null;
    try {
      const account = await this.accounts.getWithPassword(campaign.accountId);
      const list = await this.contacts.get(campaign.listId);
      const attachment = campaign.attachmentId
        ? await this.attachments.file(await this.attachments.get(campaign.attachmentId))
        : null;

      while (campaign.position < campaign.queue.length) {
        const { row, skipReason } = campaign.queue[campaign.position];
        const contact = list.rows[row - 1];
        const reason =
          skipReason ?? (campaign.skipAlreadySent && contact.status === 'sent' ? 'Already emailed' : null);
        if (reason) {
          await this.record(campaign, contact, 'skipped', reason);
          continue;
        }

        const waitMs = campaign.nextSendAt ? Math.max(0, Date.parse(campaign.nextSendAt) - Date.now()) : 0;
        if (Date.now() + waitMs > deadline) return;
        await sleep(waitMs);

        const latest = await this.campaigns.findOne({ _id: campaign.id }, { projection: { cancelRequested: 1 } });
        if (latest?.cancelRequested) return this.finish(campaign, 'cancelled');

        await this.campaigns.updateOne({ _id: campaign.id }, { $set: { currentRow: row, nextSendAt: null } });
        transporter ??= this.mailer.createTransport(account);

        try {
          await withTimeout(
            transporter.sendMail(this.buildMessage(account, contact, campaign.subject, campaign.body, attachment)),
            SEND_TIMEOUT_MS,
          );
          await this.contacts.updateRow(campaign.listId, row, {
            status: 'sent',
            lastAttemptAt: new Date().toISOString(),
            error: null,
          });
          contact.status = 'sent';
          await this.record(campaign, contact, 'sent', null, {
            consecutiveFailures: 0,
            nextSendAt: nextSendAt(campaign.delaySeconds),
          });
        } catch (err) {
          if (err instanceof SendTimeoutError) {
            // Abort the stuck connection; the next email opens a new one.
            transporter.close();
            transporter = null;
          }
          const message = describeSmtpError(err);
          await this.contacts.updateRow(campaign.listId, row, {
            status: contact.status === 'sent' ? 'sent' : 'failed',
            lastAttemptAt: new Date().toISOString(),
            error: message,
          });
          const failures = campaign.consecutiveFailures + 1;
          await this.record(campaign, contact, 'failed', message, {
            consecutiveFailures: failures,
            nextSendAt: nextSendAt(campaign.delaySeconds),
          });

          const fatal = isFatalSmtpError(err);
          if (fatal || failures >= MAX_CONSECUTIVE_FAILURES) {
            return this.finish(
              campaign,
              'stopped',
              fatal
                ? `Stopped: ${message}`
                : `Stopped after ${failures} failed emails in a row. Last error: ${message}`,
            );
          }
        }
      }

      await this.finish(campaign, 'completed');
    } catch (err) {
      await this.finish(campaign, 'stopped', `Stopped: ${(err as Error).message}`);
    } finally {
      transporter?.close();
    }
  }

  /** Saves one processed row and moves the campaign to the next one. */
  private async record(
    campaign: StoredCampaign,
    contact: ContactRow,
    result: CampaignLogEntry['result'],
    message: string | null,
    changes: Partial<Pick<StoredCampaign, 'consecutiveFailures' | 'nextSendAt'>> = {},
  ) {
    const counter = result === 'sent' ? 'sent' : result === 'failed' ? 'failed' : 'skipped';
    campaign[counter]++;
    campaign.position++;
    Object.assign(campaign, changes);
    const entry: CampaignLogEntry = {
      row: contact.row,
      email: contact.email,
      businessName: contact.businessName,
      result,
      message,
      at: new Date().toISOString(),
    };
    await this.campaigns.updateOne(
      { _id: campaign.id },
      {
        $set: { position: campaign.position, [counter]: campaign[counter], ...changes },
        $push: { log: entry },
      },
    );
  }

  private async finish(
    campaign: StoredCampaign,
    status: CampaignStatus,
    error: string | null = null,
    condition: Partial<Pick<StoredCampaign, 'leaseUntil'>> = {},
  ) {
    await this.campaigns.updateOne(
      { _id: campaign.id, status: 'running', ...condition },
      {
        $set: {
          status,
          error,
          currentRow: null,
          nextSendAt: null,
          finishedAt: new Date().toISOString(),
        },
      },
    );
  }

  private buildMessage(
    account: AccountWithPassword,
    contact: TemplateContact,
    subject: string,
    body: string,
    attachment: AttachmentFile | null,
  ): SendMailOptions {
    const text = renderTemplate(body, contact);
    return {
      from: account.fromName ? { name: account.fromName, address: account.email } : account.email,
      to: contact.email,
      subject: renderTemplate(subject, contact).replace(/\s*\r?\n\s*/g, ' ').trim(),
      text,
      html: textToHtml(text),
      attachments: attachment ? [attachment] : [],
    };
  }

  private async find(id: string): Promise<Doc<StoredCampaign>> {
    const campaign = await this.campaigns.findOne({ _id: id });
    if (!campaign) throw new NotFoundException('Campaign not found');
    return campaign;
  }
}

function isLeased(campaign: StoredCampaign, now: number) {
  return campaign.leaseUntil !== null && Date.parse(campaign.leaseUntil) > now;
}

/** The configured delay ±20%, so sends aren't perfectly regular. */
function nextSendAt(delaySeconds: number) {
  const ms = delaySeconds * 1000 * (0.8 + Math.random() * 0.4);
  return new Date(Date.now() + ms).toISOString();
}

class SendTimeoutError extends Error {}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  const controller = new AbortController();
  const timeout = sleep(ms, undefined, { signal: controller.signal }).then(() => {
    throw new SendTimeoutError(`The mail server took longer than ${ms / 1000} seconds to accept this email.`);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    controller.abort();
    timeout.catch(() => undefined);
  }
}
