import { BadRequestException, Injectable } from '@nestjs/common';
import { AccountsService, type PublicAccount } from '../accounts/accounts.service.js';
import { collection } from '../common/database.js';
import { type ContactList, ContactsService } from '../contacts/contacts.service.js';
import { TemplatesService } from '../templates/templates.service.js';
import { bulkStatus, contiguousDoneRow, groupSkips, isDoneFor, lastSentKey } from './bulk-send.js';
import { type BulkCampaign, type BulkTarget, CampaignsService } from './campaigns.service.js';
import type { BulkTargetDto, StartBulkSendDto } from './dto/bulk-send.dto.js';
import { CAMPAIGN_STEPS, type EmailKey, evaluateLeads, leadKey, type LeadProgress, stepOfEmail } from './sequence.js';

/** A sender's Bulk Send settings, as last used, and how far each lead file has been sent. */
interface StoredBulkSettings {
  accountId: string;
  listId: string | null;
  /** The email last sent: either version of the initial email, or a follow-up. */
  step: EmailKey;
  /** Null when the last bulk send started right away. */
  startAt: string | null;
  delaySeconds: number;
  fromRow: number;
  toRow: number;
  /** Last Sent Row per lead file and step, keyed `listId:step`. */
  lastSentRows: Record<string, number>;
  /** Free-text notes about the sender, written on the Bulk Send page. */
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

const DEFAULT_DELAY_SECONDS = 30;
const MAX_SCHEDULE_AHEAD_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * The Bulk Send page: every sender in one place, each sending one step of the
 * sequence to a row range of one of its lead files with its own saved email.
 * The sending itself is an ordinary campaign (see CampaignsService.startBulk).
 */
@Injectable()
export class BulkSendService {
  constructor(
    private readonly accounts: AccountsService,
    private readonly contacts: ContactsService,
    private readonly campaigns: CampaignsService,
    private readonly templates: TemplatesService,
  ) {}

  private get settings() {
    return collection<StoredBulkSettings>('bulk_sends');
  }

  async overview() {
    const [accounts, lists, saved, latest, ranges, running] = await Promise.all([
      this.accounts.list(),
      this.contacts.assignedLists(),
      this.settings.find().toArray(),
      this.campaigns.latestBulk(),
      this.campaigns.latestRanges(),
      this.campaigns.running(),
    ]);
    const now = Date.now();
    const settingsById = new Map(saved.map((doc) => [doc.accountId, doc]));
    const senders = await Promise.all(
      accounts.map(async (account) => {
        const own = lists.filter((list) => list.assignedSenderId === account.id);
        const campaign = latest.get(account.id);
        const settings = settingsById.get(account.id) ?? null;
        const lastSentRows = await this.lastSentRows(account.id, own, settings, runsFor(account.id, campaign, ranges), campaign, now);
        const other = running.find((c) => c.accountId === account.id && !c.bulk);
        return {
          account,
          files: own.map((list) => ({
            id: list.id,
            fileName: list.fileName,
            rows: list.rows.length,
            lastSentRows: Object.fromEntries(CAMPAIGN_STEPS.map((step) => [step, lastSentRows[lastSentKey(list.id, step)] ?? 0])),
          })),
          assignedLeads: own.reduce((total, list) => total + list.rows.filter((row) => !row.deleted).length, 0),
          // Notes can be saved before any bulk send, so settings only count once one was started.
          settings: settings?.step
            ? {
                listId: settings.listId,
                step: settings.step,
                startAt: settings.startAt,
                delaySeconds: settings.delaySeconds,
                fromRow: settings.fromRow,
                toRow: settings.toRow,
                updatedAt: settings.updatedAt,
              }
            : null,
          notes: settings?.notes ?? '',
          defaultDelaySeconds: settings?.delaySeconds ?? (await this.savedDelay(account.id)),
          campaign: campaign ?? null,
          status: bulkStatus(campaign, now),
          /** Another campaign this sender is sending, e.g. from its own page. A bulk send waits for it. */
          busyWith: other ? other.campaignName : null,
        };
      }),
    );
    return { now: new Date(now).toISOString(), senders };
  }

  /** How many rows of a range would be sent and skipped, and the saved email that would be used. */
  async preview(accountId: string, target: BulkTargetDto) {
    const account = await this.accounts.get(accountId);
    const at = this.startTime(target.startAt ?? null) ?? Date.now();
    const step = stepOfEmail(target.step);
    const { queue, toSend } = await this.campaigns.planBulk(account, { ...target, step }, at);
    let content = null;
    let contentError: string | null = null;
    try {
      content = await this.campaigns.bulkContent(account, target.step);
    } catch (err) {
      contentError = (err as Error).message;
    }
    const { groups, nextDueAt } = groupSkips(queue, step);
    return {
      at: new Date(at).toISOString(),
      total: queue.length,
      toSend,
      skipped: groups,
      nextDueAt,
      content,
      contentError,
    };
  }

  async start(accountId: string, dto: StartBulkSendDto) {
    const account = await this.accounts.get(accountId);
    const startAt = this.startTime(dto.startAt ?? null);
    // Record how far the previous bulk send got before a new one takes its place as the newest.
    await this.foldLatest(account);
    const campaign = await this.campaigns.startBulk({
      accountId: account.id,
      listId: dto.listId,
      email: dto.step,
      fromRow: dto.fromRow,
      toRow: dto.toRow,
      delaySeconds: dto.delaySeconds,
      startAt: startAt === null ? null : new Date(startAt).toISOString(),
    });
    const now = new Date().toISOString();
    await this.settings.updateOne(
      { _id: account.id },
      {
        $set: {
          accountId: account.id,
          listId: dto.listId,
          step: dto.step,
          startAt: startAt === null ? null : new Date(startAt).toISOString(),
          delaySeconds: dto.delaySeconds,
          fromRow: dto.fromRow,
          toRow: dto.toRow,
          updatedAt: now,
        },
        $setOnInsert: { createdAt: now, lastSentRows: {} },
      },
      { upsert: true },
    );
    return campaign;
  }

  async saveNotes(accountId: string, notes: string) {
    const account = await this.accounts.get(accountId);
    const now = new Date().toISOString();
    await this.settings.updateOne(
      { _id: account.id },
      { $set: { notes: notes.trim() }, $setOnInsert: { accountId: account.id, lastSentRows: {}, createdAt: now, updatedAt: now } },
      { upsert: true },
    );
    return { notes: notes.trim() };
  }

  /** A future start time in ms, or null to start right away. */
  private startTime(startAt: string | null): number | null {
    if (!startAt) return null;
    const at = Date.parse(startAt);
    const now = Date.now();
    if (at < now - 60_000) throw new BadRequestException('That start time has passed. Pick a later time, or start now.');
    if (at > now + MAX_SCHEDULE_AHEAD_MS) throw new BadRequestException('Pick a start time within the next 90 days.');
    return at > now ? at : null;
  }

  /**
   * Last Sent Row of each lead file and step: saved in the database and moved
   * forward as `runs` get through their rows, whichever page started them. A run
   * only moves it once it has handled its first row, and never past a row that
   * still needs the email.
   */
  private async lastSentRows(
    accountId: string,
    own: ContactList[],
    settings: StoredBulkSettings | null,
    runs: BulkCampaign[],
    /** The newest bulk send, which fills in the settings when there are none yet. */
    bulk: BulkCampaign | undefined,
    now: number,
  ): Promise<Record<string, number>> {
    const rows = { ...settings?.lastSentRows };
    const mine = runs.filter((run) => own.some((list) => list.id === run.listId));
    if (mine.length === 0) return rows;
    const progress = evaluateLeads(own, now);
    const advanced: Record<string, number> = {};
    for (const run of mine) {
      const reached = runReached(run, progress);
      if (!reached || reached.row <= (rows[reached.key] ?? 0)) continue;
      rows[reached.key] = reached.row;
      advanced[`lastSentRows.${reached.key}`] = reached.row;
    }
    if (Object.keys(advanced).length === 0) return rows;
    const at = new Date().toISOString();
    const insert: Partial<StoredBulkSettings> = bulk ? this.defaults(accountId, bulk) : { accountId, createdAt: at, updatedAt: at };
    await this.settings.updateOne({ _id: accountId }, { $max: advanced, $setOnInsert: insert }, { upsert: true });
    return rows;
  }

  private async foldLatest(account: PublicAccount) {
    const [latest, ranges] = await Promise.all([this.campaigns.latestBulk(), this.campaigns.latestRanges()]);
    const campaign = latest.get(account.id);
    const runs = runsFor(account.id, campaign, ranges);
    if (runs.length === 0) return;
    const own = await this.contacts.listsForAccount(account.id);
    const settings = await this.settings.findOne({ _id: account.id });
    await this.lastSentRows(account.id, own, settings, runs, campaign, Date.now());
  }

  /** Fields for a settings record created by the first fold, before any settings were saved. */
  private defaults(accountId: string, campaign: BulkCampaign): Omit<StoredBulkSettings, 'lastSentRows'> {
    const now = new Date().toISOString();
    return {
      accountId,
      listId: campaign.listId,
      step: campaign.email ?? campaign.step,
      startAt: null,
      delaySeconds: campaign.delaySeconds,
      fromRow: campaign.fromRow ?? 1,
      toRow: campaign.toRow ?? 1,
      createdAt: now,
      updatedAt: now,
    };
  }

  /** The pause between emails saved on the sender's page, as the starting value. */
  private async savedDelay(accountId: string): Promise<number> {
    const saved = await this.templates.account(accountId);
    return saved.template?.delaySeconds ?? (await this.templates.campaigns()).template?.delaySeconds ?? DEFAULT_DELAY_SECONDS;
  }
}

/** How far a bulk send got without a gap, judged by what each lead has actually received. */
/** Every run that could have moved one of a sender's Last Sent Rows, newest bulk send first. */
function runsFor(accountId: string, bulk: BulkCampaign | undefined, ranges: BulkCampaign[]): BulkCampaign[] {
  return [...(bulk ? [bulk] : []), ...ranges.filter((run) => run.accountId === accountId)];
}

function runReached(campaign: BulkCampaign, progress: Map<string, LeadProgress>): { key: string; row: number } | null {
  const target: BulkTarget = { listId: campaign.listId, step: campaign.step, fromRow: campaign.fromRow ?? 1, toRow: campaign.toRow ?? 1 };
  const row = contiguousDoneRow(target.fromRow, Math.min(campaign.processedThrough, target.toRow), (r) =>
    isDoneFor(progress.get(leadKey(target.listId, r)), target.step),
  );
  return row >= target.fromRow ? { key: lastSentKey(target.listId, target.step), row } : null;
}
