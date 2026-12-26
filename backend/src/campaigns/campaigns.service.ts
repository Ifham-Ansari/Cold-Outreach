import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Filter, UpdateFilter } from 'mongodb';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { SendMailOptions, Transporter } from 'nodemailer';
import { AccountsService, type AccountWithPassword, type PublicAccount } from '../accounts/accounts.service.js';
import { type AttachmentFile, AttachmentsService } from '../attachments/attachments.service.js';
import { collection, type Doc, withoutMongoId } from '../common/database.js';
import { seconds } from '../common/logging.js';
import { describeSmtpError, isFatalSmtpError, MailerService } from '../common/mailer.service.js';
import { type ContactList, type ContactRow, ContactsService, planRange } from '../contacts/contacts.service.js';
import { TemplatesService } from '../templates/templates.service.js';
import { CampaignEvents } from './campaign-events.js';
import type { CreateCampaignDto, StartStepDto, TestEmailDto } from './dto/create-campaign.dto.js';
import {
  CAMPAIGN_STEPS,
  type CampaignStep,
  dueAfter,
  emailLabel,
  type EmailKey,
  evaluateLeads,
  ineligibleReason,
  isOutOfCampaign,
  leadKey,
  stepHistory,
  stepLabel,
  type StepRecord,
  stepOfEmail,
  wasEmailed,
} from './sequence.js';
import { renderSubject, renderTemplate, type TemplateContact, textToHtml } from './template.js';

/**
 * `scheduled` and `paused` are only used by bulk sends from the Bulk Send page.
 * `interrupted` only appears on campaigns imported from the old file-based version.
 */
export type CampaignStatus = 'scheduled' | 'running' | 'paused' | 'completed' | 'cancelled' | 'stopped' | 'interrupted';

/** Campaigns that haven't finished yet. */
const ACTIVE_STATUSES: CampaignStatus[] = ['scheduled', 'running', 'paused'];
/** Campaigns the runner sends, or starts when their time comes. */
const SENDABLE_STATUSES: CampaignStatus[] = ['scheduled', 'running'];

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
  /** The (first) lead file this campaign sends to. */
  listId: string;
  listName: string;
  /** Step of the sequence this campaign sends. Campaigns created before follow-ups existed are `initial`. */
  step: CampaignStep;
  /** Which written email it sends, when that isn't simply `step`: `initial_2` is the second version of the initial email. */
  email?: EmailKey;
  /** Row range when started from the Campaigns page; null when leads were picked on a sender's page. */
  fromRow: number | null;
  toRow: number | null;
  subject: string;
  body: string;
  campaignName: string;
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
  /** Started from the Bulk Send page. */
  bulk?: boolean;
  /** Bulk sends: when sending starts. The leads and the sender's saved email are picked up at that moment. */
  startAt?: string | null;
}

/** What a bulk send sends: one step of the sequence to a row range of one of the sender's lead files. */
export interface BulkTarget {
  listId: string;
  step: CampaignStep;
  fromRow: number;
  toRow: number;
}

export interface BulkRequest extends Omit<BulkTarget, 'step'> {
  accountId: string;
  /** Either version of the initial email, or a follow-up. */
  email: EmailKey;
  delaySeconds: number;
  /** Null to start right away. */
  startAt: string | null;
}

/** The email saved for a sender and step, ready to send. */
export interface BulkContent {
  subject: string;
  body: string;
  attachmentId: string | null;
  attachmentName: string | null;
  /** `campaigns` when nothing is saved for the sender yet, and its page shows the Campaigns page email. */
  source: 'sender' | 'campaigns';
}

/** A campaign as lists and live updates show it: without its log, subject and body (only one campaign's page shows those). */
export type CampaignSummary = Omit<Campaign, 'log' | 'subject' | 'body'>;

/** A bulk send with how far it has got: every row up to `processedThrough` has been handled. */
export type BulkCampaign = CampaignSummary & { processedThrough: number };

interface QueueEntry {
  /** Missing on single-file campaigns, which use the campaign's `listId`. */
  listId?: string;
  row: number;
  skipReason: string | null;
}

interface StoredCampaign extends Campaign {
  /** Every lead to process in order, with the reason it is skipped (decided when the campaign starts). */
  queue: QueueEntry[];
  /** Index into `queue` of the next row to process. */
  position: number;
  consecutiveFailures: number;
  /** Set while a request is sending this campaign, so two requests never send it at once. */
  leaseUntil: string | null;
  /**
   * Queue position whose email is being handed to the mail server. If a run
   * finds it still set, the previous run was killed mid-send, and the email is
   * not sent again because it may already have been delivered.
   */
  inFlight?: number | null;
}

export interface RunResult {
  campaign: Campaign;
  /** How long to wait before the next run, or null when a scheduled send waits for its sender to be free. */
  retryAfterMs: number | null;
}

/*
 * The server sends each campaign in runs (see CampaignRunner). A run sends
 * emails for at most WORK_BUDGET_MS, saves its place after every email, and
 * holds a lease on the campaign so two runs never send it at once. Short runs
 * mean a campaign whose server was killed mid-run is free again soon.
 *
 * Worst case for one run: 60 s budget + one 90 s send + database writes < 200 s lease.
 */
const WORK_BUDGET_MS = 60_000;
const SEND_TIMEOUT_MS = 90_000;
/** Longer than the longest run, so a campaign whose run was killed is free again soon after. */
const LEASE_MS = 200_000;
const MAX_CONSECUTIVE_FAILURES = 5;
const LOG_ENTRIES_RETURNED = 200;
const HIDDEN_FIELDS = { queue: 0, position: 0, consecutiveFailures: 0, leaseUntil: 0, inFlight: 0 } as const;
/** A campaign without its queue, log, email and bookkeeping: what lists and live updates send. */
const SUMMARY_FIELDS = { ...HIDDEN_FIELDS, log: 0, subject: 0, body: 0 } as const;
const INTERRUPTED_MESSAGE =
  'Sending was interrupted, so delivery is unknown. It was not retried automatically, to avoid a duplicate. Check the Sent folder before sending it again.';

@Injectable()
export class CampaignsService {
  private readonly logger = new Logger('Campaigns');

  constructor(
    private readonly accounts: AccountsService,
    private readonly contacts: ContactsService,
    private readonly attachments: AttachmentsService,
    private readonly mailer: MailerService,
    private readonly templates: TemplatesService,
    private readonly events: CampaignEvents,
  ) {}

  private get campaigns() {
    return collection<StoredCampaign>('campaigns');
  }

  async list(accountId?: string): Promise<CampaignSummary[]> {
    const campaigns = await this.campaigns
      .find(accountId ? { accountId } : {}, { projection: SUMMARY_FIELDS })
      .sort({ createdAt: -1 })
      .limit(50)
      .toArray();
    return campaigns.map(toCampaign);
  }

  async get(id: string): Promise<Campaign> {
    const campaign = await this.campaigns.findOne(
      { _id: id },
      { projection: { ...HIDDEN_FIELDS, log: { $slice: -LOG_ENTRIES_RETURNED } } },
    );
    if (!campaign) throw new NotFoundException('Campaign not found');
    return toCampaign(campaign);
  }

  async start(dto: CreateCampaignDto): Promise<Campaign> {
    const email = dto.email ?? 'initial';
    const step = stepOfEmail(email);
    if (step === 'initial' && !dto.subject.trim()) {
      throw new BadRequestException('Write a subject for the initial email.');
    }
    const list = await this.contacts.get(dto.listId);
    if (!list.assignedSenderId) {
      throw new BadRequestException('Assign a sender account to this lead file before starting a campaign.');
    }
    if (dto.accountId !== list.assignedSenderId) {
      throw new BadRequestException('Campaigns must use the sender assigned to this lead file.');
    }
    const account = await this.accounts.get(list.assignedSenderId);
    const attachment = dto.attachmentId ? await this.attachments.get(dto.attachmentId) : null;
    await this.assertIdle(account);

    let queue: QueueEntry[];
    if (step === 'initial') {
      const emailedElsewhere = dto.skipAlreadySent ? await this.contacts.emailedElsewhere(list) : undefined;
      const plan = planRange(list, dto.fromRow, dto.toRow, dto.skipAlreadySent, emailedElsewhere);
      queue = plan.map((p) => ({ row: p.contact.row, skipReason: p.reason }));
      if (!queue.some((entry) => !entry.skipReason)) {
        throw new BadRequestException(
          'Nothing to send in this range: every row is invalid, a duplicate, or already emailed.',
        );
      }
    } else {
      // A follow-up goes only to leads that are due for it, exactly as on the sender's page.
      ({ queue } = await this.planBulk(account, { listId: list.id, step, fromRow: dto.fromRow, toRow: dto.toRow }, Date.now()));
      if (!queue.some((entry) => !entry.skipReason)) {
        throw new BadRequestException(`None of rows ${dto.fromRow}–${dto.toRow} can get the ${stepLabel(step).toLowerCase()} right now.`);
      }
    }
    const toSend = queue.filter((entry) => !entry.skipReason).length;

    const id = randomUUID();
    await this.campaigns.insertOne({
      _id: id,
      id,
      accountId: account.id,
      accountEmail: account.email,
      listId: list.id,
      listName: list.fileName,
      step,
      ...(email !== step ? { email } : {}),
      fromRow: dto.fromRow,
      toRow: dto.toRow,
      subject: dto.subject,
      body: dto.body,
      campaignName: dto.campaignName?.trim() || list.fileName.replace(/\.(xlsx|csv)$/i, ''),
      attachmentId: attachment?.id ?? null,
      attachmentName: attachment?.originalName ?? null,
      delaySeconds: dto.delaySeconds,
      // A follow-up is never sent twice to a lead.
      skipAlreadySent: step === 'initial' ? dto.skipAlreadySent : true,
      status: 'running',
      cancelRequested: false,
      total: queue.length,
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
      queue,
      position: 0,
      consecutiveFailures: 0,
      leaseUntil: null,
      inFlight: null,
    });
    this.logger.log(
      `${account.email}: created "${dto.campaignName?.trim() || list.fileName}" (${stepLabel(step)}, rows ${dto.fromRow}–${dto.toRow}): ${toSend} to send, ${queue.length - toSend} skipped`,
    );
    return this.announce(id);
  }

  /**
   * Sends one step of the sequence to leads picked on the sender's page. Only
   * leads eligible for that step by the server's clock are queued; the others
   * are listed as skipped. The dashboard then calls run() until it finishes.
   */
  async startStep(dto: StartStepDto): Promise<Campaign> {
    const account = await this.accounts.get(dto.accountId);
    const email = dto.email ?? dto.step;
    if (stepOfEmail(email) !== dto.step) throw new BadRequestException(`${emailLabel(email)} is not sent as ${stepLabel(dto.step).toLowerCase()}.`);
    if (dto.step === 'initial' && !dto.subject.trim()) {
      throw new BadRequestException('Write a subject for the initial email.');
    }
    const attachment = dto.attachmentId ? await this.attachments.get(dto.attachmentId) : null;
    await this.assertIdle(account);

    const lists = await this.contacts.listsForAccount(account.id);
    const progress = evaluateLeads(lists, Date.now());
    const label = stepLabel(dto.step);
    const seen = new Set<string>();
    const queue: (QueueEntry & { listId: string })[] = [];
    for (const { listId, row } of dto.leads) {
      const key = leadKey(listId, row);
      if (seen.has(key)) continue;
      seen.add(key);
      if (!progress.has(key)) {
        throw new BadRequestException(
          `Some selected leads are not in a file assigned to ${account.email}. Refresh the page and try again.`,
        );
      }
      queue.push({ listId, row, skipReason: ineligibleReason(progress.get(key), dto.step) });
    }
    const toSend = queue.filter((entry) => !entry.skipReason).length;
    if (toSend === 0) {
      throw new BadRequestException(
        `None of the selected leads can receive the ${label.toLowerCase()} right now. Refresh the page to see who is ready.`,
      );
    }

    const files = [...new Set(queue.map((entry) => entry.listId))].map((id) => lists.find((list) => list.id === id)!);
    const id = randomUUID();
    await this.campaigns.insertOne({
      _id: id,
      id,
      accountId: account.id,
      accountEmail: account.email,
      listId: files[0].id,
      listName: files.length === 1 ? files[0].fileName : `${files.length} lead files`,
      step: dto.step,
      ...(email !== dto.step ? { email } : {}),
      fromRow: null,
      toRow: null,
      subject: dto.subject,
      body: dto.body,
      campaignName: `${emailLabel(email)} · ${account.email}`,
      attachmentId: attachment?.id ?? null,
      attachmentName: attachment?.originalName ?? null,
      delaySeconds: dto.delaySeconds,
      skipAlreadySent: true,
      status: 'running',
      cancelRequested: false,
      total: queue.length,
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
      queue,
      position: 0,
      consecutiveFailures: 0,
      leaseUntil: null,
      inFlight: null,
    });
    this.logger.log(`${account.email}: created ${emailLabel(email)} send to picked leads: ${toSend} to send, ${queue.length - toSend} skipped`);
    return this.announce(id);
  }

  /** The step each lead still waiting in a running campaign is about to get, keyed `listId:row`, per sender. */
  async queuedLeads(): Promise<Map<string, Map<string, CampaignStep>>> {
    // Worked out in the database, so only the row numbers still to send come back, not whole queues.
    const groups = await this.campaigns
      .aggregate<{ _id: { accountId: string; listId: string; step: CampaignStep }; rows: number[] }>([
        { $match: { status: 'running' } },
        {
          $project: {
            accountId: 1,
            listId: 1,
            step: { $ifNull: ['$step', 'initial'] },
            waiting: {
              $filter: {
                input: { $slice: ['$queue', '$position', { $max: [1, { $size: '$queue' }] }] },
                cond: { $eq: [{ $ifNull: ['$$this.skipReason', null] }, null] },
              },
            },
          },
        },
        { $unwind: '$waiting' },
        {
          $group: {
            _id: { accountId: '$accountId', listId: { $ifNull: ['$waiting.listId', '$listId'] }, step: '$step' },
            rows: { $push: '$waiting.row' },
          },
        },
      ])
      .toArray();
    const byAccount = new Map<string, Map<string, CampaignStep>>();
    for (const { _id, rows } of groups) {
      const queued = byAccount.get(_id.accountId) ?? new Map<string, CampaignStep>();
      byAccount.set(_id.accountId, queued);
      for (const row of rows) queued.set(leadKey(_id.listId, row), _id.step);
    }
    // A sender with a running campaign counts as sending even when nothing is left to send.
    for (const { accountId } of await this.running()) if (!byAccount.has(accountId)) byAccount.set(accountId, new Map());
    return byAccount;
  }

  /** The campaigns sending right now, with just enough to name them. */
  async running(): Promise<Pick<Campaign, 'id' | 'accountId' | 'campaignName' | 'bulk'>[]> {
    return this.campaigns.find({ status: 'running' }, { projection: { _id: 0, id: 1, accountId: 1, campaignName: 1, bulk: 1 } }).toArray();
  }

  /** Campaigns that are sending or waiting to start, for the runner to pick up when the server starts. */
  async unfinishedIds(): Promise<string[]> {
    const docs = await this.campaigns.find({ status: { $in: SENDABLE_STATUSES } }, { projection: { _id: 1 } }).toArray();
    return docs.map((doc) => doc._id);
  }

  /** The sender's bulk sends whose start time has come and that wait for the sender to be free. */
  async waitingIds(accountId: string): Promise<string[]> {
    const docs = await this.campaigns
      .find({ status: 'scheduled', accountId, startAt: { $lte: new Date().toISOString() } }, { projection: { _id: 1 } })
      .toArray();
    return docs.map((doc) => doc._id);
  }

  /** Sends the next emails of a running campaign for up to WORK_BUDGET_MS. `signal` stops it before its next email. */
  async run(id: string, signal?: AbortSignal): Promise<RunResult> {
    const startedAt = Date.now();
    let current = await this.find(id);
    if (current.status === 'scheduled') {
      await this.activate(current);
      current = await this.find(id);
      if (current.status === 'scheduled') return { campaign: await this.get(id), retryAfterMs: scheduledRetryMs(current) };
    }
    if (current.status !== 'running') return { campaign: await this.get(id), retryAfterMs: 0 };
    if (isLeased(current, startedAt)) {
      // Held by another run, or by a server that was killed mid-run: try again once the lease runs out.
      const retryAfterMs = Date.parse(current.leaseUntil!) - startedAt + 1000;
      this.logger.debug(`${tag(current)}: already being sent by another run, trying again in ${seconds(retryAfterMs)}`);
      return { campaign: await this.get(id), retryAfterMs };
    }

    const leaseUntil = new Date(startedAt + LEASE_MS).toISOString();
    const campaign = await this.campaigns.findOneAndUpdate(
      { _id: id, status: 'running', leaseUntil: current.leaseUntil },
      { $set: { leaseUntil } },
      { returnDocument: 'after' },
    );
    // Another run claimed it between the read and the update.
    if (!campaign) return { campaign: await this.get(id), retryAfterMs: LEASE_MS };

    const before = { sent: campaign.sent, failed: campaign.failed, skipped: campaign.skipped };
    this.logger.log(`${tag(campaign)}: run started at row ${campaign.position + 1} of ${campaign.queue.length}`);
    try {
      await this.sendBatch(campaign, startedAt + WORK_BUDGET_MS, signal);
    } finally {
      await this.save({ _id: id, leaseUntil }, { $set: { leaseUntil: null, currentRow: null } });
    }

    const after = await this.get(id);
    const untilNextSend = after.nextSendAt ? Date.parse(after.nextSendAt) - Date.now() : 0;
    // Long pauses are mostly waited out between runs; the next run waits out the rest.
    const retryAfterMs = after.status === 'running' ? Math.max(0, untilNextSend - WORK_BUDGET_MS / 2) : 0;
    this.logger.log(
      `${tag(after)}: run ended after ${seconds(Date.now() - startedAt)}: ${after.sent - before.sent} sent, ${after.failed - before.failed} failed, ` +
        `${after.skipped - before.skipped} skipped this run (total ${after.sent}/${after.toSend} sent), status ${after.status}` +
        (after.status === 'running' ? `, next run in ${seconds(retryAfterMs)}` : ''),
    );
    return { campaign: after, retryAfterMs };
  }

  async cancel(id: string): Promise<Campaign> {
    const requested = await this.save({ _id: id, status: { $in: ACTIVE_STATUSES } }, { $set: { cancelRequested: true } });
    if (!requested) {
      await this.find(id);
      throw new BadRequestException('This campaign is not running.');
    }
    // A run in progress stops before its next email. If nothing is sending right
    // now (it is scheduled, paused, or between runs), finish the campaign here.
    const campaign = await this.find(id);
    this.logger.log(`${tag(campaign)}: cancel requested`);
    if (!isLeased(campaign, Date.now())) {
      await this.finish(campaign, 'cancelled', null, { leaseUntil: campaign.leaseUntil });
    }
    return this.get(id);
  }

  /** Stops a sending campaign before its next email. Resuming carries on from the next row. */
  async pause(id: string): Promise<Campaign> {
    const paused = await this.save({ _id: id, status: 'running', cancelRequested: false }, { $set: { status: 'paused' } });
    if (!paused) {
      await this.find(id);
      throw new BadRequestException('Only a campaign that is sending can be paused.');
    }
    this.logger.log(`${tag(paused)}: paused at ${paused.sent}/${paused.toSend} sent`);
    this.events.emit('released', paused.accountId);
    return this.get(id);
  }

  async resume(id: string): Promise<Campaign> {
    const campaign = await this.find(id);
    if (campaign.status !== 'paused') throw new BadRequestException('This campaign is not paused.');
    if (await this.otherRunning(campaign)) {
      throw new ConflictException(`${campaign.accountEmail} is sending another campaign. Resume this one when it finishes.`);
    }
    if (await this.save({ _id: id, status: 'paused' }, { $set: { status: 'running' } })) {
      this.logger.log(`${tag(campaign)}: resumed`);
      this.events.emit('ready', id);
    }
    return this.get(id);
  }

  /**
   * A bulk send from the Bulk Send page. It waits as `scheduled` until its start
   * time and until its sender isn't sending anything else, then picks up the
   * leads and the sender's saved email and runs like any other campaign.
   */
  async startBulk(request: BulkRequest): Promise<Campaign> {
    const account = await this.accounts.get(request.accountId);
    const active = await this.campaigns.findOne(
      { bulk: true, accountId: account.id, status: { $in: ACTIVE_STATUSES } },
      { projection: { _id: 1 } },
    );
    if (active) {
      throw new ConflictException(`${account.email} already has a bulk send in progress. Cancel it, or wait for it to finish.`);
    }
    const startAt = request.startAt ?? new Date().toISOString();
    const step = stepOfEmail(request.email);
    // Checked now as well, so problems show up when scheduling rather than at the start time.
    const { list, queue, toSend } = await this.planBulk(account, { ...request, step }, Math.max(Date.now(), Date.parse(startAt)));
    const content = await this.bulkContent(account, request.email);
    if (toSend === 0) {
      throw new BadRequestException(
        `None of rows ${request.fromRow}–${request.toRow} can get the ${stepLabel(step).toLowerCase()}${request.startAt ? ' at that time' : ' right now'}.`,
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
      step,
      ...(request.email !== step ? { email: request.email } : {}),
      fromRow: request.fromRow,
      toRow: request.toRow,
      subject: content.subject,
      body: content.body,
      campaignName: `Bulk send · ${emailLabel(request.email)}`,
      attachmentId: content.attachmentId,
      attachmentName: content.attachmentName,
      delaySeconds: request.delaySeconds,
      skipAlreadySent: true,
      status: 'scheduled',
      bulk: true,
      startAt,
      cancelRequested: false,
      total: queue.length,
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
      queue: [],
      position: 0,
      consecutiveFailures: 0,
      leaseUntil: null,
      inFlight: null,
    });
    this.logger.log(
      `${account.email}: bulk send of ${emailLabel(request.email)} created for ${list.fileName} rows ${request.fromRow}–${request.toRow} (${toSend} to send, ${request.delaySeconds}s delay), ${request.startAt ? `scheduled for ${startAt}` : 'starting now'}`,
    );
    await this.activate(await this.find(id));
    return this.announce(id);
  }

  /** Each row of the range with the reason it can't get the step at time `at`, or null when it can. */
  async planBulk(account: PublicAccount, target: BulkTarget, at: number) {
    const lists = await this.contacts.listsForAccount(account.id);
    const list = lists.find((candidate) => candidate.id === target.listId);
    if (!list) throw new BadRequestException(`This lead file is not assigned to ${account.email}.`);
    if (target.fromRow < 1 || target.toRow < target.fromRow) {
      throw new BadRequestException('Start row must be 1 or more and not after the end row.');
    }
    if (target.toRow > list.rows.length) {
      throw new BadRequestException(`${list.fileName} only has ${list.rows.length} rows.`);
    }
    const progress = evaluateLeads(lists, at, (await this.queuedLeads()).get(account.id));
    const queue = list.rows.slice(target.fromRow - 1, target.toRow).map((row) => ({
      listId: list.id,
      row: row.row,
      skipReason: ineligibleReason(progress.get(leadKey(list.id, row.row)), target.step),
    }));
    return { list, progress, queue, toSend: queue.filter((entry) => !entry.skipReason).length };
  }

  /** The email saved for this sender, as the sender's page shows it. */
  async bulkContent(account: PublicAccount, key: EmailKey): Promise<BulkContent> {
    const saved = await this.templates.account(account.id);
    let email = saved.template?.steps[key] ?? null;
    let source: BulkContent['source'] = 'sender';
    // Until anything is saved for the sender, its page starts the initial email from the Campaigns page email.
    if (!saved.exists && key === 'initial') {
      email = (await this.templates.campaigns()).template;
      source = 'campaigns';
    }
    const name = account.fromName || account.email;
    const label = emailLabel(key).replace(/^Initial/, 'initial').replace(/^Follow/, 'follow');
    if (!email?.body.trim() || (stepOfEmail(key) === 'initial' && !email.subject.trim())) {
      throw new BadRequestException(`There is no saved ${label} for ${name} yet. Write it on the sender's page first.`);
    }
    if (email.attachmentChoice !== 'none' && !email.attachment) {
      throw new BadRequestException(
        `The ${label} saved for ${name} needs its ${email.attachmentChoice} picked again on the sender's page (or set the attachment to None).`,
      );
    }
    return {
      subject: email.subject,
      body: email.body,
      attachmentId: email.attachment?.id ?? null,
      attachmentName: email.attachment?.originalName ?? null,
      source,
    };
  }

  /** The newest bulk send of each sender, keyed by sender. */
  /**
   * The newest campaign of each sender per lead file and step that sent a range
   * of rows: from the Bulk Send page or from the Campaigns page. Both move that
   * file's Last Sent Row. Campaigns for leads picked on a sender's page have no
   * range, so they are left out.
   */
  async latestRanges(): Promise<BulkCampaign[]> {
    const docs = await this.campaigns
      .aggregate<Doc<StoredCampaign>>([
        { $match: { fromRow: { $ne: null }, toRow: { $ne: null } } },
        { $sort: { createdAt: -1 } },
        { $project: { queue: 0, log: 0, subject: 0, body: 0, consecutiveFailures: 0, leaseUntil: 0, inFlight: 0 } },
        { $group: { _id: { accountId: '$accountId', listId: '$listId', step: '$step' }, doc: { $first: '$$ROOT' } } },
        { $replaceRoot: { newRoot: '$doc' } },
      ])
      .toArray();
    // Both pages queue one entry per row of the range, in order.
    return docs.map(({ position, ...doc }) => ({ ...toCampaign(doc), processedThrough: (doc.fromRow ?? 1) - 1 + position }));
  }

  async latestBulk(): Promise<Map<string, BulkCampaign>> {
    const docs = await this.campaigns
      .aggregate<Doc<StoredCampaign>>([
        { $match: { bulk: true } },
        { $sort: { createdAt: -1 } },
        { $project: { queue: 0, log: 0, subject: 0, body: 0, consecutiveFailures: 0, leaseUntil: 0, inFlight: 0 } },
        { $group: { _id: '$accountId', doc: { $first: '$$ROOT' } } },
        { $replaceRoot: { newRoot: '$doc' } },
      ])
      .toArray();
    return new Map(
      docs.map(({ position, ...doc }) => [
        doc.accountId,
        // A bulk send's queue has one entry per row of its range, in order.
        { ...toCampaign(doc), processedThrough: (doc.fromRow ?? 1) - 1 + position },
      ]),
    );
  }

  async sendTest(dto: TestEmailDto) {
    const account = await this.accounts.getWithPassword(dto.accountId);
    const attachment = dto.attachmentId
      ? await this.attachments.file(await this.attachments.get(dto.attachmentId))
      : null;
    const sample = await this.testLead(dto);
    // Filled in from a real lead, but delivered only to the test address.
    const message = { ...this.buildMessage(account, sample.contact, dto.subject, dto.body, attachment), to: dto.to };

    const transporter = this.mailer.createTransport(account);
    try {
      const info = await withTimeout(transporter.sendMail(message), SEND_TIMEOUT_MS);
      this.logger.log(`${account.email}: test email sent to ${dto.to}`);
      return { ok: true, messageId: info.messageId as string, sample: sample.from };
    } catch (err) {
      this.logger.warn(`${account.email}: test email to ${dto.to} failed: ${describeSmtpError(err)}`);
      throw new BadRequestException(describeSmtpError(err));
    } finally {
      transporter.close();
    }
  }

  /**
   * A real lead to fill in a test email's placeholders, so every column of the
   * file (e.g. {{name}}, {{phone}}) shows real data: the first lead with an
   * email address in the given file, or else in the sender's first lead file.
   */
  private async testLead(dto: TestEmailDto): Promise<{
    contact: TemplateContact;
    from: { fileName: string; row: number; name: string } | null;
  }> {
    const chosen = dto.listId ? await this.contacts.get(dto.listId).catch(() => null) : null;
    const lists = chosen ? [chosen] : await this.contacts.listsForAccount(dto.accountId);
    for (const list of lists) {
      const row = list.rows.find((candidate) => candidate.valid && !candidate.deleted) ?? list.rows.find((candidate) => !candidate.deleted);
      if (row) return { contact: row, from: { fileName: list.fileName, row: row.row, name: row.businessName } };
    }
    return {
      contact: { businessName: 'Sample Business', location: 'Sample City', email: dto.to, extraData: {} },
      from: null,
    };
  }

  /** Each sender runs one campaign at a time. */
  private async assertIdle(account: PublicAccount) {
    if (await this.campaigns.findOne({ status: 'running', accountId: account.id }, { projection: { _id: 1 } })) {
      throw new ConflictException(
        `${account.email} is already sending a campaign. Wait for it to finish or cancel it first.`,
      );
    }
  }

  private async otherRunning(campaign: StoredCampaign) {
    return this.campaigns.findOne(
      { accountId: campaign.accountId, status: 'running', _id: { $ne: campaign.id } },
      { projection: { _id: 1 } },
    );
  }

  /**
   * Starts a scheduled bulk send once its time has come and its sender is free,
   * picking up the leads and the sender's saved email at that moment.
   */
  private async activate(campaign: Doc<StoredCampaign>) {
    if (campaign.status !== 'scheduled' || Date.parse(campaign.startAt ?? '') > Date.now()) return;
    if (await this.otherRunning(campaign)) {
      this.logger.debug(`${tag(campaign)}: waiting for the sender's other campaign to finish`);
      return;
    }
    try {
      const account = await this.accounts.get(campaign.accountId);
      const { list, queue, toSend } = await this.planBulk(account, bulkTarget(campaign), Date.now());
      const content = await this.bulkContent(account, campaign.email ?? campaign.step);
      const started = await this.save(
        { _id: campaign.id, status: 'scheduled', cancelRequested: false },
        {
          $set: {
            status: 'running',
            listName: list.fileName,
            subject: content.subject,
            body: content.body,
            attachmentId: content.attachmentId,
            attachmentName: content.attachmentName,
            queue,
            total: queue.length,
            toSend,
          },
        },
      );
      if (started) this.logger.log(`${tag(campaign)}: started, ${toSend} of ${queue.length} rows to send`);
    } catch (err) {
      this.logger.warn(`${tag(campaign)}: didn't start: ${(err as Error).message}`);
      await this.finish(campaign, 'stopped', `Didn't start: ${(err as Error).message}`);
    }
  }

  private async sendBatch(campaign: Doc<StoredCampaign>, deadline: number, signal?: AbortSignal) {
    if (campaign.cancelRequested) return this.finish(campaign, 'cancelled');
    const step = campaign.step ?? 'initial';

    let transporter: Transporter | null = null;
    try {
      const account = await this.accounts.getWithPassword(campaign.accountId);
      const lists = new Map<string, ContactList>();
      const listFor = async (listId: string) => {
        if (!lists.has(listId)) lists.set(listId, await this.contacts.get(listId));
        return lists.get(listId)!;
      };
      const attachment = campaign.attachmentId
        ? await this.attachments.file(await this.attachments.get(campaign.attachmentId))
        : null;
      if (attachment) {
        this.logger.debug(`${tag(campaign)}: attachment ${attachment.filename} (${(attachment.content.length / 1024 / 1024).toFixed(1)} MB) ready`);
      }

      while (campaign.position < campaign.queue.length) {
        // The server is shutting down; the next start carries on from this row.
        if (signal?.aborted) return;
        const { row, skipReason, listId = campaign.listId } = campaign.queue[campaign.position];
        const contact = (await listFor(listId)).rows[row - 1];

        if (campaign.inFlight === campaign.position) {
          await this.resolveInterruptedSend(campaign, listId, contact, step);
          continue;
        }

        const reason = skipReason ?? skipReasonAtSend(contact, step, campaign.skipAlreadySent);
        if (reason) {
          this.logger.debug(`${tag(campaign)}: row ${row} ${contact.email || '(no email)'} skipped: ${reason}`);
          await this.record(campaign, contact, 'skipped', reason);
          continue;
        }

        const waitMs = campaign.nextSendAt ? Math.max(0, Date.parse(campaign.nextSendAt) - Date.now()) : 0;
        if (Date.now() + waitMs > deadline) return;
        if (waitMs > 0) this.logger.debug(`${tag(campaign)}: waiting ${seconds(waitMs)} before row ${row}`);
        try {
          await sleep(waitMs, undefined, { signal });
        } catch (err) {
          if (signal?.aborted) return;
          throw err;
        }

        const latest = await this.campaigns.findOne({ _id: campaign.id }, { projection: { cancelRequested: 1, status: 1 } });
        if (latest?.cancelRequested) return this.finish(campaign, 'cancelled');
        // Paused: stop before this email. Resuming carries on from here.
        if (latest?.status === 'paused') {
          this.logger.log(`${tag(campaign)}: stopping before row ${row} because it was paused`);
          return;
        }

        // Checked and marked in one database operation, so a step is never sent twice to the same lead.
        const claim = await this.contacts.claimStep(
          listId,
          row,
          step,
          campaign.id,
          step === 'initial' && !campaign.skipAlreadySent,
        );
        if (!claim) {
          this.logger.debug(`${tag(campaign)}: row ${row} ${contact.email} skipped: ${stepLabel(step)} was already sent`);
          await this.record(campaign, contact, 'skipped', `${stepLabel(step)} was already sent to this lead`);
          continue;
        }

        campaign.inFlight = campaign.position;
        await this.save({ _id: campaign.id }, { $set: { currentRow: row, nextSendAt: null, inFlight: campaign.position } });
        if (!transporter) {
          this.logger.debug(`${tag(campaign)}: connecting to ${account.host}:${account.port}; the connection is reused for the rest of this run`);
          // One login per run instead of one per email.
          transporter = this.mailer.createTransport(account, { pool: true });
        }

        let sendError: unknown = null;
        const sendStartedAt = Date.now();
        try {
          await withTimeout(
            transporter.sendMail(this.buildMessage(account, contact, campaign.subject, campaign.body, attachment)),
            SEND_TIMEOUT_MS,
          );
        } catch (err) {
          sendError = err;
        }

        const progress = `${campaign.sent + campaign.failed + 1}/${campaign.toSend}`;
        if (!sendError) {
          this.logger.log(`${tag(campaign)}: row ${row} → ${contact.email} sent in ${seconds(Date.now() - sendStartedAt)} [${progress}]`);
          await this.saveSent(listId, contact, step, campaign.id);
          await this.record(campaign, contact, 'sent', null, {
            consecutiveFailures: 0,
            nextSendAt: nextSendAt(campaign.delaySeconds),
            inFlight: null,
          });
          continue;
        }

        if (sendError instanceof SendTimeoutError) {
          // Abort the stuck connection; the next email opens a new one.
          transporter.close();
          transporter = null;
        }
        const message = describeSmtpError(sendError);
        this.logger.warn(`${tag(campaign)}: row ${row} → ${contact.email} FAILED after ${seconds(Date.now() - sendStartedAt)} [${progress}]: ${message}`);
        await this.saveFailed(listId, contact, step, campaign.id, message, claim.previous);
        const failures = campaign.consecutiveFailures + 1;
        await this.record(campaign, contact, 'failed', message, {
          consecutiveFailures: failures,
          nextSendAt: nextSendAt(campaign.delaySeconds),
          inFlight: null,
        });

        const fatal = isFatalSmtpError(sendError);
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

      await this.finish(campaign, 'completed');
    } catch (err) {
      await this.finish(campaign, 'stopped', `Stopped: ${(err as Error).message}`);
    } finally {
      transporter?.close();
    }
  }

  /** Saves a successful send on the lead. The next follow-up's timer starts from this actual send time. */
  private async saveSent(listId: string, contact: ContactRow, step: CampaignStep, campaignId: string) {
    const sentAt = new Date().toISOString();
    const record: StepRecord = { status: 'sent', campaignId, attemptedAt: sentAt, sentAt, error: null };
    await this.contacts.saveStep(listId, contact.row, step, record, {
      ...(step === 'initial' ? { status: 'sent' as const } : {}),
      currentStage: step,
      nextFollowupAt: dueAfter(step, sentAt),
      lastAttemptAt: sentAt,
      error: null,
    });
    if (step === 'initial') contact.status = 'sent';
    contact.steps = { ...contact.steps, [step]: record };
  }

  /** Saves a failed send on the lead; it stays eligible, so it can be retried. */
  private async saveFailed(
    listId: string,
    contact: ContactRow,
    step: CampaignStep,
    campaignId: string,
    message: string,
    previous: StepRecord | null,
  ) {
    const now = new Date().toISOString();
    // A failed resend keeps the earlier successful send, so the lead's timeline doesn't move.
    const record: StepRecord =
      previous?.status === 'sent' ? previous : { status: 'failed', campaignId, attemptedAt: now, sentAt: null, error: message };
    await this.contacts.saveStep(listId, contact.row, step, record, {
      ...(step === 'initial' ? { status: wasEmailed(contact) ? ('sent' as const) : ('failed' as const) } : {}),
      lastAttemptAt: now,
      error: message,
    });
  }

  /** The previous run stopped while this email was being handed to the mail server. */
  private async resolveInterruptedSend(campaign: StoredCampaign, listId: string, contact: ContactRow, step: CampaignStep) {
    const record = contact.steps?.[step];
    if (record?.status === 'sent' && record.campaignId === campaign.id) {
      // Delivered and saved; only the campaign's own bookkeeping was cut off.
      return this.record(campaign, contact, 'sent', null, {
        consecutiveFailures: 0,
        nextSendAt: nextSendAt(campaign.delaySeconds),
        inFlight: null,
      });
    }
    this.logger.warn(`${tag(campaign)}: row ${contact.row} ${contact.email} was cut off mid-send last run; marked failed, not retried`);
    await this.contacts.failStepIfSending(listId, contact.row, step, campaign.id, INTERRUPTED_MESSAGE);
    await this.record(campaign, contact, 'failed', INTERRUPTED_MESSAGE, { inFlight: null });
  }

  /** Saves one processed row and moves the campaign to the next one. */
  private async record(
    campaign: StoredCampaign,
    contact: ContactRow,
    result: CampaignLogEntry['result'],
    message: string | null,
    changes: Partial<Pick<StoredCampaign, 'consecutiveFailures' | 'nextSendAt' | 'inFlight'>> = {},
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
    await this.save(
      { _id: campaign.id },
      {
        $set: { position: campaign.position, [counter]: campaign[counter], ...changes },
        $push: { log: entry },
      },
    );
    this.events.emit('log', { campaignId: campaign.id, entry });
  }

  private async finish(
    campaign: StoredCampaign,
    status: CampaignStatus,
    error: string | null = null,
    condition: Partial<Pick<StoredCampaign, 'leaseUntil'>> = {},
  ) {
    const ended = await this.save(
      { _id: campaign.id, status: { $in: ACTIVE_STATUSES }, ...condition },
      {
        $set: {
          status,
          error,
          currentRow: null,
          nextSendAt: null,
          inFlight: null,
          finishedAt: new Date().toISOString(),
        },
      },
    );
    if (!ended) return;
    const summary = `${tag(ended)}: ${status} (${ended.sent} sent, ${ended.failed} failed, ${ended.skipped} skipped)`;
    if (status === 'stopped') this.logger.error(`${summary}: ${error}`);
    else this.logger.log(summary);
    // Ended while an email was being handed to the mail server, e.g. cancelled after a run was killed.
    const entry = campaign.inFlight != null ? campaign.queue[campaign.inFlight] : undefined;
    if (entry) {
      await this.contacts.failStepIfSending(
        entry.listId ?? campaign.listId,
        entry.row,
        campaign.step ?? 'initial',
        campaign.id,
        INTERRUPTED_MESSAGE,
      );
    }
    this.events.emit('released', ended.accountId);
  }

  /** Saves a change to a campaign and, when the filter matched, shows its new state on every open dashboard. */
  private async save(filter: Filter<Doc<StoredCampaign>>, update: UpdateFilter<Doc<StoredCampaign>>) {
    const doc = await this.campaigns.findOneAndUpdate(filter, update, { returnDocument: 'after', projection: SUMMARY_FIELDS });
    if (doc) this.events.emit('update', toCampaign(doc));
    return doc;
  }

  /** Shows a new campaign on every open dashboard and hands it to the runner. */
  private async announce(id: string): Promise<Campaign> {
    const campaign = await this.get(id);
    const { log: _log, subject: _subject, body: _body, ...update } = campaign;
    this.events.emit('update', update);
    this.events.emit('ready', id);
    return campaign;
  }

  private buildMessage(
    account: AccountWithPassword,
    contact: TemplateContact,
    subject: string,
    body: string,
    attachment: AttachmentFile | null,
  ): SendMailOptions {
    const text = renderTemplate(body, contact);
    const renderedSubject = renderSubject(subject, contact);
    return {
      from: account.fromName ? { name: account.fromName, address: account.email } : account.email,
      to: contact.email,
      ...(renderedSubject ? { subject: renderedSubject } : {}),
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

/** How a campaign is named in the logs: its sender and name. */
function tag(campaign: Pick<Campaign, 'accountEmail' | 'campaignName'>) {
  return `[${campaign.accountEmail} · ${campaign.campaignName}]`;
}

function toCampaign<T extends { step?: CampaignStep }>(doc: Doc<T>): T {
  const campaign = withoutMongoId(doc);
  return { ...campaign, step: campaign.step ?? 'initial' };
}

/** Re-checked right before sending, because a lead can change after its campaign was created. */
function skipReasonAtSend(contact: ContactRow, step: CampaignStep, skipAlreadySent: boolean): string | null {
  if (contact.deleted) return 'Deleted from the lead file';
  if (isOutOfCampaign(contact)) return 'Out from campaign';
  if (contact.status === 'unsubscribed') return 'Unsubscribed';
  if (step === 'initial') return skipAlreadySent && wasEmailed(contact) ? 'Already emailed' : null;
  if (contact.status === 'replied') return 'Marked as replied';
  const history = stepHistory(contact);
  if (history[step]?.status === 'sent') return `${stepLabel(step)} was already sent`;
  const previous = CAMPAIGN_STEPS[CAMPAIGN_STEPS.indexOf(step) - 1];
  if (history[previous]?.status !== 'sent') return `${stepLabel(previous)} has not been sent yet`;
  return null;
}

function bulkTarget(campaign: StoredCampaign): BulkTarget {
  return { listId: campaign.listId, step: campaign.step ?? 'initial', fromRow: campaign.fromRow ?? 1, toRow: campaign.toRow ?? 1 };
}

/** A scheduled bulk send is tried again at its start time. Once that has passed it waits for its sender to be free (null). */
function scheduledRetryMs(campaign: StoredCampaign): number | null {
  const untilStart = Date.parse(campaign.startAt ?? '') - Date.now();
  return untilStart > 0 ? untilStart + 500 : null;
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
