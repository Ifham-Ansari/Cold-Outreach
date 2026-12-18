import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import type { Filter, UpdateFilter } from 'mongodb';
import { randomUUID } from 'node:crypto';
import {
  CAMPAIGN_STEPS,
  type CampaignStep,
  isOutOfCampaign,
  OUT_OF_CAMPAIGN_OUTCOMES,
  SENDING_STALE_MS,
  type StepHistory,
  stepHistory,
  type StepRecord,
  wasEmailed,
} from '../campaigns/sequence.js';
import { CollectionMirror } from '../common/collection-mirror.js';
import { collection, type Doc, withoutMongoId } from '../common/database.js';
import { parseContactsWorkbook, type ParsedSheet } from './xlsx-parser.js';

export type RowStatus =
  | 'pending'
  | 'sent'
  | 'followup_1'
  | 'followup_2'
  | 'followup_3'
  | 'followup_4'
  | 'followup_5'
  | 'completed'
  | 'replied'
  | 'failed'
  | 'unsubscribed';

export interface ContactRow {
  /** 1-based position in the uploaded list; this is what ranges refer to. */
  row: number;
  businessName: string;
  location: string;
  email: string;
  valid: boolean;
  /** Every column of the row, keyed like its {{placeholder}}. Missing on lists uploaded before it existed. */
  extraData?: Record<string, string>;
  /** Overall result of the initial email (plus replied/unsubscribed). Per-step results are in `steps`. */
  status: RowStatus;
  /** Last step successfully sent. */
  currentStage?: string | null;
  /** When the next follow-up becomes ready, saved when the previous step is sent. */
  nextFollowupAt?: string | null;
  /** Each campaign step sent (or attempted) to this lead. */
  steps?: StepHistory;
  lastAttemptAt: string | null;
  error: string | null;
  /**
   * Deleted from the Import Leads page: every detail and the send history are
   * erased, and only this empty slot is left, so other leads keep their row numbers.
   */
  deleted?: boolean;
  /**
   * Set on the Leads page. Won, lost, not interested and out of campaign take the
   * lead out of the campaign (no emails at all); a conversation also marks the lead replied.
   */
  outcome?: LeadOutcome | null;
}

/** How a lead turned out, set on the Leads page. Replied is its own column there: the `replied` row status. */
export const LEAD_OUTCOMES = ['conversation', 'won', 'lost', 'not_interested', 'out_of_campaign'] as const;
export type LeadOutcome = (typeof LEAD_OUTCOMES)[number];

/** One lead on the Leads page, with the file and sender it belongs to. */
export interface LeadListRow {
  listId: string;
  fileName: string;
  senderId: string | null;
  row: number;
  businessName: string;
  location: string;
  email: string;
  valid: boolean;
  status: RowStatus;
  stage: LeadFilterStage;
  /** Marked replied, here or on the sender's Assigned leads page. */
  replied: boolean;
  outcome: LeadOutcome | null;
  /** When the lead was last sent an email. */
  lastSentAt: string | null;
}

/** The dashboard's numbers, across every lead of every file. */
export interface LeadStats {
  totals: {
    /** Leads in every file, deleted rows left out. */
    leads: number;
    /** Leads that were sent the initial email. */
    emailed: number;
    replied: number;
    conversation: number;
    won: number;
    lost: number;
    notInterested: number;
    outOfCampaign: number;
    unsubscribed: number;
  };
  /** Leads that were sent each email of the sequence. */
  steps: { step: CampaignStep; sent: number }[];
  /** Emails sent per day, oldest first, in the browser's time zone. */
  daily: { date: string; initial: number; followups: number }[];
}

/** Counts for a group of leads on the Analytics page. */
export interface AnalyticsCounts {
  /** Leads, deleted rows left out. */
  leads: number;
  /** Leads that were sent the initial email. */
  emailed: number;
  replied: number;
  conversation: number;
  won: number;
  lost: number;
  notInterested: number;
  outOfCampaign: number;
  unsubscribed: number;
  /** Leads without a valid email address. */
  invalid: number;
  /** Emails sent, the initial one and follow-ups. */
  emailsSent: number;
  followupsSent: number;
  /** Emails whose last attempt failed and that haven't been sent since. */
  failed: number;
}

/** Everything the Analytics page shows, across every lead of every file. */
export interface LeadAnalytics {
  totals: AnalyticsCounts;
  /** Per email of the sequence: leads it was sent to, and leads whose send failed. */
  steps: { step: CampaignStep; sent: number; failed: number }[];
  /** The leads marked replied, split by their outcome; the buckets add up to `replied`. */
  afterReply: {
    replied: number;
    won: number;
    conversation: number;
    lost: number;
    notInterested: number;
    outOfCampaign: number;
    noOutcome: number;
    /** Leads with an outcome (won, lost, conversation, not interested) that aren't marked replied, so aren't counted here. */
    outcomeWithoutReply: number;
  };
  /** Replied leads by the last email they had been sent; `none` for leads marked replied before any email. */
  repliesByLastStep: { step: CampaignStep | 'none'; replied: number }[];
  bySender: ({ senderId: string | null; files: number } & AnalyticsCounts)[];
  byFile: ({ listId: string; fileName: string; senderId: string | null; uploadedAt: string } & AnalyticsCounts)[];
  /** Emails sent per day, oldest first, in the browser's time zone. */
  daily: { date: string; initial: number; followups: number }[];
}

export interface LeadsFilter {
  search?: string;
  /** An outcome, or `none` for leads without one. */
  outcome?: LeadOutcome | 'none';
  replied?: 'yes' | 'no';
  stage?: LeadFilterStage;
  /** A sender id, or `none` for files without a sender. */
  senderId?: string;
  listId?: string;
}

/** Where a lead is in the sequence, for the Import Leads filter: the furthest email it has received. */
export const LEAD_STAGES = ['not_sent', 'sent', 'followup_1', 'followup_2', 'followup_3', 'followup_4', 'followup_5'] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];
/** Sequence stages plus delivery failures that can be retried. */
export const LEAD_FILTER_STAGES = [...LEAD_STAGES, 'failed'] as const;
export type LeadFilterStage = (typeof LEAD_FILTER_STAGES)[number];

export interface ContactList {
  id: string;
  fileName: string;
  sheetName: string;
  uploadedAt: string;
  headers: ParsedSheet['headers'];
  /** The sender this file's leads are emailed from. */
  assignedSenderId?: string | null;
  assignedAt?: string | null;
  rows: ContactRow[];
}

type RowPatch = Partial<Pick<ContactRow, 'status' | 'currentStage' | 'nextFollowupAt' | 'lastAttemptAt' | 'error'>>;

export type ListSummary = Omit<ContactList, 'rows'> & {
  /** Row slots, including deleted rows, so row numbers and ranges stay the same. */
  total: number;
  valid: number;
  sent: number;
  failed: number;
  deleted: number;
};

export interface PlannedRow {
  contact: ContactRow;
  action: 'send' | 'skip';
  reason: string | null;
}

const byUploadedAt = (a: ContactList, b: ContactList) => a.uploadedAt.localeCompare(b.uploadedAt);

/**
 * Lead files are read from memory (see CollectionMirror): loading them from the
 * database for every page took seconds. Every write goes to the database through
 * `this.mirror.write()`, so the next read sees it.
 */
@Injectable()
export class ContactsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Leads');
  private readonly mirror = new CollectionMirror<ContactList>('lists', 'lead files');

  private get lists() {
    return collection<ContactList>('lists');
  }

  onApplicationBootstrap() {
    this.mirror.warm();
  }

  async onApplicationShutdown() {
    await this.mirror.close();
  }

  /** A file as kept in memory. Shared: never modify it (use `get()` for a copy you can change). */
  private async stored(id: string, notFound = 'Contact list not found'): Promise<Doc<ContactList>> {
    const list = await this.mirror.get(id);
    if (!list) throw new NotFoundException(notFound);
    return list;
  }

  async importWorkbook(fileName: string, buffer: Buffer): Promise<ListSummary> {
    const parsed = await parseContactsWorkbook(buffer, /\.csv$/i.test(fileName) ? 'csv' : 'xlsx');
    const id = randomUUID();
    const list: Doc<ContactList> = {
      _id: id,
      id,
      fileName,
      sheetName: parsed.sheetName,
      uploadedAt: new Date().toISOString(),
      headers: parsed.headers,
      assignedSenderId: null,
      assignedAt: null,
      rows: parsed.contacts.map((contact, i) => ({
        row: i + 1,
        ...contact,
        status: 'pending',
        currentStage: null,
        nextFollowupAt: null,
        steps: {},
        lastAttemptAt: null,
        error: null,
      })),
    };
    await this.mirror.write(id, (session) => this.lists.insertOne(list, { session }));
    this.logger.log(`Imported ${fileName}: ${list.rows.length} rows, ${list.rows.filter((row) => row.valid).length} with a valid email`);
    return summarize(list);
  }

  async summaries(): Promise<ListSummary[]> {
    const lists = await this.mirror.all();
    return lists.toSorted((a, b) => byUploadedAt(b, a)).map(summarize);
  }

  /** A copy of the file, safe to change. */
  async get(id: string): Promise<ContactList> {
    return withoutMongoId(structuredClone(await this.stored(id)));
  }

  /** Addresses the file's sender has already emailed from its other files, so the same lead isn't emailed twice. */
  async emailedElsewhere(list: ContactList): Promise<Set<string>> {
    if (!list.assignedSenderId) return new Set();
    const others = (await this.mirror.all()).filter((other) => other.assignedSenderId === list.assignedSenderId && other._id !== list.id);
    return new Set(others.flatMap((other) => other.rows.filter(wasEmailed).map((row) => row.email)));
  }

  /** Every file assigned to the sender, oldest upload first. Shared with other callers: read them, never modify them. */
  async listsForAccount(accountId: string): Promise<ContactList[]> {
    const lists = await this.mirror.all();
    return lists.filter((list) => list.assignedSenderId === accountId).sort(byUploadedAt).map(withoutMongoId);
  }

  /** Every file that has a sender, oldest upload first. Shared with other callers: read them, never modify them. */
  async assignedLists(): Promise<ContactList[]> {
    const lists = await this.mirror.all();
    return lists.filter((list) => typeof list.assignedSenderId === 'string').sort(byUploadedAt).map(withoutMongoId);
  }

  /**
   * One page of a file's leads, optionally only those whose name or email
   * contains `search` and that are at `stage`. `counts` has how many leads
   * matching the search are at each stage. Deleted rows are never listed.
   */
  async page(id: string, page: number, pageSize: number, { search = '', stage }: { search?: string; stage?: LeadFilterStage } = {}) {
    const list = withoutMongoId(await this.stored(id));
    const needle = search.trim().toLowerCase();
    const found = list.rows.filter(
      (row) => !row.deleted && (!needle || [row.businessName, row.email, row.extraData?.name].some((value) => value?.toLowerCase().includes(needle))),
    );
    const counts = Object.fromEntries(LEAD_FILTER_STAGES.map((key) => [key, 0])) as Record<LeadFilterStage, number>;
    for (const row of found) counts[leadFilterStage(row)]++;
    const matching = stage ? found.filter((row) => leadFilterStage(row) === stage) : found;

    const totalPages = Math.max(1, Math.ceil(matching.length / pageSize));
    const current = Math.min(Math.max(1, page), totalPages);
    const start = (current - 1) * pageSize;
    return {
      list: summarize(list),
      page: current,
      pageSize,
      totalPages,
      matching: matching.length,
      counts: { all: found.length, ...counts },
      rows: matching.slice(start, start + pageSize),
    };
  }

  async rangeStats(id: string, fromRow: number, toRow: number, skipAlreadySent: boolean) {
    const list = withoutMongoId(await this.stored(id));
    const plan = planRange(list, fromRow, toRow, skipAlreadySent, skipAlreadySent ? await this.emailedElsewhere(list) : undefined);
    const count = (reason: string) => plan.filter((p) => p.reason === reason).length;
    return {
      total: plan.length,
      toSend: plan.filter((p) => p.action === 'send').length,
      invalid: count('Invalid or missing email'),
      alreadySent: count('Already emailed'),
      duplicates: count('Duplicate email in this range'),
      unsubscribed: count('Unsubscribed'),
      deleted: count('Deleted'),
      outOfCampaign: count('Out from campaign'),
    };
  }

  /** Assigns the whole file to one sender. Campaign progress is kept per lead, so it survives reassignment. */
  async assignSender(id: string, assignedSenderId: string | null): Promise<ListSummary> {
    const current = await this.stored(id, 'Lead file not found');
    const assignedAt = assignedSenderId ? new Date().toISOString() : null;
    const { matchedCount } = await this.mirror.write(
      id,
      (session) =>
        this.lists.updateOne(
          { _id: id },
          (current.assignedSenderId ?? null) === assignedSenderId ? { $set: { assignedSenderId } } : { $set: { assignedSenderId, assignedAt } },
          { session },
        ),
      ({ modifiedCount }) => modifiedCount > 0,
    );
    if (!matchedCount) throw new NotFoundException('Lead file not found');
    const list = await this.stored(id, 'Lead file not found');
    this.logger.log(`${list.fileName}: ${assignedSenderId ? `assigned to sender ${assignedSenderId}` : 'unassigned'}`);
    return summarize(list);
  }

  /** Marks a lead as replied or unsubscribed so it gets no more emails; `pending` undoes that. The send history is kept. */
  async setRowStatus(id: string, row: number, status: Extract<RowStatus, 'replied' | 'unsubscribed' | 'pending'>) {
    const contact = (await this.stored(id)).rows[row - 1];
    if (!contact || contact.deleted) throw new NotFoundException('Lead not found');
    // Saved explicitly so rows emailed before per-step tracking keep their history once `status` changes.
    const steps = stepHistory(contact);
    const restored: RowStatus =
      steps.initial?.status === 'sent' ? 'sent' : steps.initial?.status === 'failed' ? 'failed' : 'pending';
    await this.setFields(id, row, { status: status === 'pending' ? restored : status, steps });
    return { ok: true };
  }

  /**
   * Every lead of every file, newest file first, optionally only those whose
   * name or email contains `search` and that match the filters. `counts` has how
   * many leads matching everything but the outcome filter have each outcome.
   */
  async allLeads(page: number, pageSize: number, filter: LeadsFilter = {}) {
    const lists = (await this.mirror.all()).toSorted((a, b) => byUploadedAt(b, a));

    const needle = filter.search?.trim().toLowerCase() ?? '';
    const found: LeadListRow[] = [];
    for (const list of lists) {
      const senderId = list.assignedSenderId ?? null;
      if (filter.listId && list._id !== filter.listId) continue;
      if (filter.senderId && (filter.senderId === 'none' ? senderId !== null : senderId !== filter.senderId)) continue;
      for (const row of list.rows) {
        if (row.deleted) continue;
        if (needle && ![row.businessName, row.email, row.extraData?.name].some((value) => value?.toLowerCase().includes(needle))) continue;
        const stage = leadFilterStage(row);
        if (filter.stage && stage !== filter.stage) continue;
        const history = stepHistory(row);
        const sentTimes = Object.values(history).map((record) => record?.sentAt).filter((at): at is string => Boolean(at));
        found.push({
          listId: list._id,
          fileName: list.fileName,
          senderId,
          row: row.row,
          businessName: row.businessName,
          location: row.location,
          email: row.email,
          valid: row.valid,
          status: row.status,
          stage,
          replied: row.status === 'replied',
          // Leads marked with the earlier single dropdown may still say `replied`, which is now its own column.
          outcome: LEAD_OUTCOMES.includes(row.outcome as LeadOutcome) ? (row.outcome as LeadOutcome) : null,
          lastSentAt: sentTimes.sort().at(-1) ?? null,
        });
      }
    }

    const byOutcome = (lead: LeadListRow) => !filter.outcome || (lead.outcome ?? 'none') === filter.outcome;
    const byReplied = (lead: LeadListRow) => !filter.replied || lead.replied === (filter.replied === 'yes');
    // Each count leaves out its own filter, so the options show how many each would give.
    const withReplied = found.filter(byReplied);
    const counts = { all: withReplied.length, none: 0, conversation: 0, won: 0, lost: 0, not_interested: 0, out_of_campaign: 0 };
    for (const lead of withReplied) counts[lead.outcome ?? 'none']++;
    const repliedCounts = { yes: 0, no: 0 };
    for (const lead of found.filter(byOutcome)) repliedCounts[lead.replied ? 'yes' : 'no']++;
    const matching = withReplied.filter(byOutcome);
    const totalPages = Math.max(1, Math.ceil(matching.length / pageSize));
    const current = Math.min(Math.max(1, page), totalPages);
    const start = (current - 1) * pageSize;
    return { page: current, pageSize, totalPages, matching: matching.length, counts, repliedCounts, rows: matching.slice(start, start + pageSize) };
  }

  /**
   * The dashboard's numbers: leads, replies and outcomes, how many leads got
   * each email of the sequence, and emails sent per day over the last `days`
   * days. Days follow the browser's time zone (`tzOffset` as from
   * `Date.getTimezoneOffset()`, in minutes).
   */
  async stats(days: number, tzOffset: number, now = Date.now()): Promise<LeadStats> {
    const lists = await this.mirror.all();

    const DAY = 24 * 60 * 60 * 1000;
    const localDay = (ms: number) => Math.floor((ms - tzOffset * 60_000) / DAY);
    const today = localDay(now);
    const daily = Array.from({ length: days }, (_, i) => ({
      date: new Date((today - days + 1 + i) * DAY).toISOString().slice(0, 10),
      initial: 0,
      followups: 0,
    }));
    const totals = { leads: 0, emailed: 0, replied: 0, conversation: 0, won: 0, lost: 0, notInterested: 0, outOfCampaign: 0, unsubscribed: 0 };
    const sentPerStep = Object.fromEntries(CAMPAIGN_STEPS.map((step) => [step, 0])) as Record<CampaignStep, number>;

    for (const list of lists) {
      for (const row of list.rows) {
        if (row.deleted) continue;
        totals.leads++;
        if (row.status === 'replied') totals.replied++;
        if (row.status === 'unsubscribed') totals.unsubscribed++;
        if (row.outcome === 'conversation') totals.conversation++;
        if (row.outcome === 'won') totals.won++;
        if (row.outcome === 'lost') totals.lost++;
        if (row.outcome === 'not_interested') totals.notInterested++;
        if (row.outcome === 'out_of_campaign') totals.outOfCampaign++;
        const history = stepHistory(row);
        for (const step of CAMPAIGN_STEPS) {
          const record = history[step];
          if (record?.status !== 'sent') continue;
          sentPerStep[step]++;
          const day = record.sentAt ? localDay(Date.parse(record.sentAt)) - (today - days + 1) : -1;
          if (day >= 0 && day < days) daily[day][step === 'initial' ? 'initial' : 'followups']++;
        }
      }
    }
    totals.emailed = sentPerStep.initial;
    return { totals, steps: CAMPAIGN_STEPS.map((step) => ({ step, sent: sentPerStep[step] })), daily };
  }

  /**
   * The Analytics page: the dashboard's numbers in more detail, per sender and
   * per lead file, what happened to the leads that replied, which email they
   * replied after, and emails sent per day over the last `days` days (in the
   * browser's time zone, `tzOffset` as from `Date.getTimezoneOffset()`).
   */
  async analytics(days: number, tzOffset: number, now = Date.now()): Promise<LeadAnalytics> {
    const lists = (await this.mirror.all()).toSorted((a, b) => byUploadedAt(b, a));

    const DAY = 24 * 60 * 60 * 1000;
    const localDay = (ms: number) => Math.floor((ms - tzOffset * 60_000) / DAY);
    const first = localDay(now) - days + 1;
    const daily = Array.from({ length: days }, (_, i) => ({
      date: new Date((first + i) * DAY).toISOString().slice(0, 10),
      initial: 0,
      followups: 0,
    }));
    const empty = (): AnalyticsCounts => ({
      leads: 0,
      emailed: 0,
      replied: 0,
      conversation: 0,
      won: 0,
      lost: 0,
      notInterested: 0,
      outOfCampaign: 0,
      unsubscribed: 0,
      invalid: 0,
      emailsSent: 0,
      followupsSent: 0,
      failed: 0,
    });
    const totals = empty();
    const steps = Object.fromEntries(CAMPAIGN_STEPS.map((step) => [step, { sent: 0, failed: 0 }])) as Record<CampaignStep, { sent: number; failed: number }>;
    const afterReply = { replied: 0, won: 0, conversation: 0, lost: 0, notInterested: 0, outOfCampaign: 0, noOutcome: 0, outcomeWithoutReply: 0 };
    const repliesByLastStep = new Map<CampaignStep | 'none', number>([['none', 0], ...CAMPAIGN_STEPS.map((step) => [step, 0] as const)]);
    const senders = new Map<string | null, { senderId: string | null; files: number } & AnalyticsCounts>();
    const byFile: LeadAnalytics['byFile'] = [];

    for (const list of lists) {
      const senderId = list.assignedSenderId ?? null;
      const file = { listId: list._id, fileName: list.fileName, senderId, uploadedAt: list.uploadedAt, ...empty() };
      const sender = senders.get(senderId) ?? { senderId, files: 0, ...empty() };
      senders.set(senderId, sender);
      sender.files++;
      byFile.push(file);

      for (const row of list.rows) {
        if (row.deleted) continue;
        const history = stepHistory(row);
        const replied = row.status === 'replied';
        let lastStep: CampaignStep | null = null;
        for (const group of [totals, file, sender]) {
          group.leads++;
          if (!row.valid) group.invalid++;
          if (replied) group.replied++;
          if (row.status === 'unsubscribed') group.unsubscribed++;
          if (row.outcome === 'conversation') group.conversation++;
          if (row.outcome === 'won') group.won++;
          if (row.outcome === 'lost') group.lost++;
          if (row.outcome === 'not_interested') group.notInterested++;
          if (row.outcome === 'out_of_campaign') group.outOfCampaign++;
        }
        for (const step of CAMPAIGN_STEPS) {
          const record = history[step];
          if (record?.status === 'failed') {
            steps[step].failed++;
            for (const group of [totals, file, sender]) group.failed++;
          }
          if (record?.status !== 'sent') continue;
          lastStep = step;
          steps[step].sent++;
          for (const group of [totals, file, sender]) {
            group.emailsSent++;
            if (step === 'initial') group.emailed++;
            else group.followupsSent++;
          }
          const day = record.sentAt ? localDay(Date.parse(record.sentAt)) - first : -1;
          if (day >= 0 && day < days) daily[day][step === 'initial' ? 'initial' : 'followups']++;
        }

        if (replied) {
          afterReply.replied++;
          if (row.outcome === 'won') afterReply.won++;
          else if (row.outcome === 'conversation') afterReply.conversation++;
          else if (row.outcome === 'lost') afterReply.lost++;
          else if (row.outcome === 'not_interested') afterReply.notInterested++;
          else if (row.outcome === 'out_of_campaign') afterReply.outOfCampaign++;
          else afterReply.noOutcome++;
          const key = lastStep ?? 'none';
          repliesByLastStep.set(key, repliesByLastStep.get(key)! + 1);
        } else if (row.outcome === 'won' || row.outcome === 'lost' || row.outcome === 'conversation' || row.outcome === 'not_interested') {
          afterReply.outcomeWithoutReply++;
        }
      }
    }

    return {
      totals,
      steps: CAMPAIGN_STEPS.map((step) => ({ step, ...steps[step] })),
      afterReply,
      repliesByLastStep: [...repliesByLastStep].map(([step, count]) => ({ step, replied: count })),
      bySender: [...senders.values()],
      byFile,
      daily,
    };
  }

  /**
   * The Leads page's Replied column: marks the lead replied (the existing way
   * to stop its follow-ups, the same as on the sender's Assigned leads page), or
   * puts it back as it was. An unsubscribed lead stays unsubscribed.
   */
  async setReplied(listId: string, row: number, replied: boolean) {
    const contact = (await this.stored(listId)).rows[row - 1];
    if (!contact || contact.deleted) throw new NotFoundException('Lead not found');
    // Saved explicitly so rows emailed before per-step tracking keep their history once `status` changes.
    const steps = stepHistory(contact);
    const restored: RowStatus =
      steps.initial?.status === 'sent' ? 'sent' : steps.initial?.status === 'failed' ? 'failed' : 'pending';
    const status: RowStatus =
      contact.status === 'unsubscribed' ? 'unsubscribed' : replied ? 'replied' : contact.status === 'replied' ? restored : contact.status;
    await this.setFields(listId, row, { status, steps });
    return { replied: status === 'replied', status };
  }

  /**
   * Sets how a lead turned out. Won, lost, not interested and out of campaign take
   * the lead out of the campaign: it gets no emails at all until the outcome is cleared. A
   * conversation means the lead replied, so it is marked replied too (clearing
   * the outcome leaves that as it is).
   */
  async setOutcome(listId: string, row: number, outcome: LeadOutcome | null) {
    const contact = (await this.stored(listId)).rows[row - 1];
    if (!contact || contact.deleted) throw new NotFoundException('Lead not found');
    const steps = stepHistory(contact);
    const status: RowStatus = outcome === 'conversation' && contact.status !== 'unsubscribed' ? 'replied' : contact.status;
    await this.setFields(listId, row, { outcome, status, steps });
    return { outcome, status };
  }

  /**
   * Deletes one lead: its details and send history are erased from the
   * database, so it gets no more emails (follow-ups included). An empty slot is
   * kept so every other lead keeps its row number, which ranges, Last Sent Rows
   * and campaigns in progress refer to.
   */
  async deleteRow(listId: string, row: number): Promise<ListSummary> {
    const contact = (await this.stored(listId)).rows[row - 1];
    if (!contact || contact.deleted) throw new NotFoundException('That row was not found. It may already be deleted.');
    const emptied: ContactRow = {
      row,
      businessName: '',
      location: '',
      email: '',
      valid: false,
      extraData: {},
      status: 'pending',
      currentStage: null,
      nextFollowupAt: null,
      steps: {},
      lastAttemptAt: null,
      error: null,
      deleted: true,
    };
    await this.mirror.write(
      listId,
      (session) =>
        this.lists.updateOne(
          { _id: listId, [`rows.${row - 1}.row`]: row } as Filter<Doc<ContactList>>,
          { $set: { [`rows.${row - 1}`]: emptied } } as UpdateFilter<Doc<ContactList>>,
          { session },
        ),
      ({ modifiedCount }) => modifiedCount > 0,
    );
    return summarize(await this.stored(listId));
  }

  /** Updates one row in place, so concurrent campaigns on the same list never overwrite each other. */
  async updateRow(listId: string, row: number, patch: RowPatch) {
    await this.setFields(listId, row, patch);
  }

  /**
   * Marks `step` as being sent to one lead by a campaign. Returns null, and
   * changes nothing, when the step was already sent (unless `allowResend`),
   * another campaign is sending it right now, or the lead unsubscribed. The
   * check and the update are one database operation, so two campaigns can
   * never both send the same step to a lead. Also returns the step's previous
   * record, so a failed resend can put it back.
   */
  async claimStep(
    listId: string,
    row: number,
    step: CampaignStep,
    campaignId: string,
    allowResend: boolean,
  ): Promise<{ previous: StepRecord | null } | null> {
    const path = `rows.${row - 1}`;
    const stepPath = `${path}.steps.${step}`;
    const now = new Date();
    const blockedRowStatuses =
      step !== 'initial'
        ? ['replied', 'unsubscribed']
        : allowResend
          ? ['unsubscribed']
          : // Rows emailed before per-step tracking existed only have a row status.
            ['sent', 'followup_1', 'followup_2', 'followup_3', 'followup_4', 'followup_5', 'completed', 'replied', 'unsubscribed'];
    const staleBefore = new Date(now.getTime() - SENDING_STALE_MS).toISOString();
    const record: StepRecord = { status: 'sending', campaignId, attemptedAt: now.toISOString(), sentAt: null, error: null };
    const before = await this.mirror.write(listId, (session) =>
      this.lists.findOneAndUpdate(
      {
        _id: listId,
        [`${path}.row`]: row,
        [`${path}.deleted`]: { $ne: true },
        [`${path}.outcome`]: { $nin: OUT_OF_CAMPAIGN_OUTCOMES },
        [`${path}.status`]: { $nin: blockedRowStatuses },
        $or: [
          { [`${stepPath}.status`]: { $nin: allowResend ? ['sending'] : ['sent', 'sending'] } },
          { [`${stepPath}.status`]: 'sending', [`${stepPath}.campaignId`]: campaignId },
          // Left behind by a run that was killed mid-send.
          { [`${stepPath}.status`]: 'sending', [`${stepPath}.attemptedAt`]: { $lt: staleBefore } },
        ],
      } as Filter<Doc<ContactList>>,
      { $set: { [stepPath]: record } } as UpdateFilter<Doc<ContactList>>,
      { returnDocument: 'before', projection: { rows: { $slice: [row - 1, 1] } }, session },
      ),
      (claimed) => claimed !== null,
    );
    if (!before) return null;
    const previousRow = before.rows[0];
    return { previous: previousRow ? (stepHistory(previousRow)[step] ?? null) : null };
  }

  /** Saves the result of sending one step to one lead. */
  async saveStep(listId: string, row: number, step: CampaignStep, record: StepRecord, patch: RowPatch = {}) {
    await this.setFields(listId, row, { ...patch, [`steps.${step}`]: record });
  }

  /** Records an interrupted send as failed, if the step is still marked as being sent by `campaignId`. */
  async failStepIfSending(listId: string, row: number, step: CampaignStep, campaignId: string, error: string) {
    await this.setFields(
      listId,
      row,
      { [`steps.${step}.status`]: 'failed', [`steps.${step}.error`]: error, lastAttemptAt: new Date().toISOString(), error },
      { [`steps.${step}.status`]: 'sending', [`steps.${step}.campaignId`]: campaignId },
    );
  }

  /** Deletes the file and all of its leads from the database. */
  async remove(id: string): Promise<void> {
    // A campaign part-way through this file would stop with an error, so it has to be stopped first.
    const active = await collection<{ campaignName: string; listId: string; status: string; queue: { listId?: string }[] }>(
      'campaigns',
    ).findOne(
      { status: { $in: ['scheduled', 'running', 'paused'] }, $or: [{ listId: id }, { 'queue.listId': id }] },
      { projection: { campaignName: 1 } },
    );
    if (active) {
      throw new ConflictException(`“${active.campaignName}” is sending to this lead file. Stop or cancel it first, then delete the file.`);
    }
    const { deletedCount } = await this.mirror.write(
      id,
      (session) => this.lists.deleteOne({ _id: id }, { session }),
      (result) => result.deletedCount > 0,
    );
    if (!deletedCount) throw new NotFoundException('Contact list not found');
    this.logger.log(`Lead file ${id} deleted`);
    // The Bulk Send page's Last Sent Rows for this file go too.
    const bulk = collection<{ listId: string | null }>('bulk_sends');
    await bulk.updateMany({}, { $unset: Object.fromEntries(CAMPAIGN_STEPS.map((step) => [`lastSentRows.${id}:${step}`, ''])) });
    await bulk.updateMany({ listId: id }, { $set: { listId: null } });
  }

  /** Sets fields of one row (paths relative to the row), only if the row matches `where`. */
  private async setFields(
    listId: string,
    row: number,
    fields: Record<string, unknown>,
    where: Record<string, unknown> = {},
  ) {
    const path = `rows.${row - 1}`;
    const inRow = (entries: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(entries).map(([key, value]) => [`${path}.${key}`, value]));
    // A deleted row stays empty, even if a send that was in progress finishes afterwards.
    await this.mirror.write(
      listId,
      (session) =>
        this.lists.updateOne(
          { _id: listId, [`${path}.row`]: row, [`${path}.deleted`]: { $ne: true }, ...inRow(where) } as Filter<Doc<ContactList>>,
          { $set: inRow(fields) } as UpdateFilter<Doc<ContactList>>,
          { session },
        ),
      ({ modifiedCount }) => modifiedCount > 0,
    );
  }
}

/**
 * Decides, for each row in the range, whether it gets an email. Used both
 * for the preview counts and when a campaign starts, so they always agree.
 */
export function planRange(
  list: ContactList,
  fromRow: number,
  toRow: number,
  skipAlreadySent: boolean,
  emailedElsewhere: ReadonlySet<string> = new Set(),
): PlannedRow[] {
  if (fromRow < 1 || toRow < fromRow) {
    throw new BadRequestException('"From" row must be 1 or more and not after the "To" row.');
  }
  if (toRow > list.rows.length) {
    throw new BadRequestException(`This list only has ${list.rows.length} rows.`);
  }

  // Includes leads that have moved on to follow-ups or replied, and addresses emailed from the sender's other files.
  const alreadySent = new Set(
    skipAlreadySent ? [...list.rows.filter(wasEmailed).map((r) => r.email), ...emailedElsewhere] : [],
  );
  const inThisRange = new Set<string>();

  return list.rows.slice(fromRow - 1, toRow).map((contact): PlannedRow => {
    if (contact.deleted) return { contact, action: 'skip', reason: 'Deleted' };
    if (isOutOfCampaign(contact)) return { contact, action: 'skip', reason: 'Out from campaign' };
    if (!contact.valid) return { contact, action: 'skip', reason: 'Invalid or missing email' };
    if (contact.status === 'unsubscribed') return { contact, action: 'skip', reason: 'Unsubscribed' };
    if (alreadySent.has(contact.email)) return { contact, action: 'skip', reason: 'Already emailed' };
    if (inThisRange.has(contact.email)) return { contact, action: 'skip', reason: 'Duplicate email in this range' };
    inThisRange.add(contact.email);
    return { contact, action: 'send', reason: null };
  });
}

function summarize({ rows, ...meta }: ContactList | Doc<ContactList>): ListSummary {
  const { _id: _omit, ...rest } = meta as Doc<Omit<ContactList, 'rows'>>;
  return {
    ...rest,
    assignedSenderId: rest.assignedSenderId ?? null,
    assignedAt: rest.assignedAt ?? null,
    total: rows.length,
    valid: rows.filter((r) => r.valid).length,
    sent: rows.filter(wasEmailed).length,
    failed: rows.filter((r) => r.status === 'failed').length,
    deleted: rows.filter((r) => r.deleted).length,
  };
}

/** The furthest email a lead has received: not sent yet, the initial email ("sent"), or a follow-up. */
export function leadStage(row: ContactRow): LeadStage {
  const history = stepHistory(row);
  for (let i = CAMPAIGN_STEPS.length - 1; i > 0; i--) {
    if (history[CAMPAIGN_STEPS[i]]?.status === 'sent') return CAMPAIGN_STEPS[i] as LeadStage;
  }
  return history.initial?.status === 'sent' ? 'sent' : 'not_sent';
}

/** Failed is a filter-only state: it means the next send in the sequence can be retried. */
export function leadFilterStage(row: ContactRow): LeadFilterStage {
  if (row.status === 'failed') return 'failed';
  if (!row.valid || row.status === 'replied' || row.status === 'unsubscribed' || isOutOfCampaign(row)) return leadStage(row);
  const history = stepHistory(row);
  const lastSentIndex = CAMPAIGN_STEPS.findLastIndex((step) => history[step]?.status === 'sent');
  const nextStep = CAMPAIGN_STEPS[lastSentIndex + 1];
  return nextStep && history[nextStep]?.status === 'failed' ? 'failed' : leadStage(row);
}
