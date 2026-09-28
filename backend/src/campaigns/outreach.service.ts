import { Injectable, NotFoundException } from '@nestjs/common';
import { AccountsService } from '../accounts/accounts.service.js';
import { type ContactList, type ContactRow, ContactsService } from '../contacts/contacts.service.js';
import { CampaignsService } from './campaigns.service.js';
import {
  type CampaignStep,
  type EvaluatedLead,
  evaluatedRows,
  evaluateLeads,
  leadKey,
  type OutreachOverview,
  schedule,
  stepHistory,
  summarizeOverview,
  summarizeSteps,
} from './sequence.js';

export interface FileSummary {
  id: string;
  fileName: string;
  uploadedAt: string;
  assignedAt: string | null;
  /** Header row, for placeholders. */
  columns: string[];
  /** Most common city (or location) of the file's leads. */
  area: string | null;
  /** Most common state/country, when the sheet has those columns. */
  region: string | null;
  total: number;
  contacted: number;
  /** Leads that haven't had the initial email yet. */
  remaining: number;
  completed: number;
  /** Leads with a follow-up ready now. */
  ready: number;
  currentStep: CampaignStep | null;
  nextStep: CampaignStep | null;
  nextDueAt: string | null;
  status: OutreachOverview['status'] | 'ready' | 'sending';
}

/** Campaign progress per sender, worked out from the timestamps saved on each lead. */
@Injectable()
export class OutreachService {
  constructor(
    private readonly accounts: AccountsService,
    private readonly contacts: ContactsService,
    private readonly campaigns: CampaignsService,
  ) {}

  /** Every sender with a short summary, for the outreach and notification pages. */
  async overview() {
    const [accounts, lists, queued] = await Promise.all([
      this.accounts.list(),
      this.contacts.assignedLists(),
      this.campaigns.queuedLeads(),
    ]);
    const now = Date.now();
    return {
      now: new Date(now).toISOString(),
      schedule: schedule(),
      accounts: accounts.map((account) => {
        const own = lists.filter((list) => list.assignedSenderId === account.id);
        const leads = evaluatedRows(own, evaluateLeads(own, now, queued.get(account.id)));
        const steps = summarizeSteps(leads);
        return {
          account,
          fileCount: own.length,
          sending: queued.has(account.id),
          overview: summarizeOverview(leads, steps),
          steps,
        };
      }),
    };
  }

  /** Everything the sender's page shows. */
  async account(accountId: string) {
    const account = await this.accounts.get(accountId);
    const { lists, progress, now } = await this.evaluate(account.id);
    const leads = evaluatedRows(lists, progress);
    const steps = summarizeSteps(leads);
    return {
      now: new Date(now).toISOString(),
      schedule: schedule(),
      account,
      overview: summarizeOverview(leads, steps),
      steps,
      files: lists.map((list) => fileSummary(list, evaluatedRows([list], progress))),
      campaigns: await this.campaigns.list(account.id),
    };
  }

  /** Leads that can receive `step` right now, in file and row order. */
  async eligible(accountId: string, step: CampaignStep) {
    const account = await this.accounts.get(accountId);
    const { lists, progress, now } = await this.evaluate(account.id);
    const leads = lists.flatMap((list) =>
      list.rows.flatMap((row) => {
        const lead = progress.get(leadKey(list.id, row.row))!;
        if (lead.nextStep !== step || !lead.eligible) return [];
        return [
          {
            listId: list.id,
            fileName: list.fileName,
            row: row.row,
            businessName: row.businessName,
            location: row.location,
            email: row.email,
            state: lead.state,
            lastSentAt: lead.lastSentAt,
            dueAt: lead.dueAt,
            note: lead.note,
          },
        ];
      }),
    );
    return { now: new Date(now).toISOString(), step, leads };
  }

  /** Leads whose current failed send is for this sequence step. */
  async failed(accountId: string, step: CampaignStep) {
    const account = await this.accounts.get(accountId);
    const { lists, progress, now } = await this.evaluate(account.id);
    const leads = lists.flatMap((list) =>
      list.rows.flatMap((row) => {
        const lead = progress.get(leadKey(list.id, row.row))!;
        if (lead.state !== 'failed' || lead.nextStep !== step) return [];
        return [
          {
            listId: list.id,
            fileName: list.fileName,
            row: row.row,
            businessName: row.businessName,
            location: row.location,
            email: row.email,
            state: lead.state,
            lastSentAt: lead.lastSentAt,
            dueAt: lead.dueAt,
            note: lead.note,
          },
        ];
      }),
    );
    return { now: new Date(now).toISOString(), step, leads };
  }

  /** One assigned file's leads, with each lead's campaign progress. */
  async file(accountId: string, listId: string, page: number, pageSize: number, state?: 'failed') {
    const account = await this.accounts.get(accountId);
    const { lists, progress, now } = await this.evaluate(account.id);
    const list = lists.find((l) => l.id === listId);
    if (!list) throw new NotFoundException(`This lead file is not assigned to ${account.email}.`);
    const leads = list.rows.filter((row) => !row.deleted && (!state || progress.get(leadKey(list.id, row.row))?.state === state));
    const totalPages = Math.max(1, Math.ceil(leads.length / pageSize));
    const current = Math.min(Math.max(1, page), totalPages);
    const rows = leads.slice((current - 1) * pageSize, current * pageSize);
    return {
      now: new Date(now).toISOString(),
      file: fileSummary(list, evaluatedRows([list], progress)),
      page: current,
      pageSize,
      totalPages,
      matching: leads.length,
      // `steps` includes rows emailed before per-step tracking existed.
      rows: rows.map((row) => ({ ...row, steps: stepHistory(row), progress: progress.get(leadKey(list.id, row.row))! })),
    };
  }

  private async evaluate(accountId: string) {
    // Evaluated across all of the sender's files at once, so duplicates between files are caught.
    const [lists, queued] = await Promise.all([
      this.contacts.listsForAccount(accountId),
      this.campaigns.queuedLeads(),
    ]);
    const now = Date.now();
    return { lists, now, progress: evaluateLeads(lists, now, queued.get(accountId)) };
  }
}

function fileSummary(list: ContactList, leads: EvaluatedLead[]): FileSummary {
  const steps = summarizeSteps(leads);
  const overview = summarizeOverview(leads, steps);
  const ready = steps.slice(1).reduce((total, step) => total + step.ready, 0);
  return {
    id: list.id,
    fileName: list.fileName,
    uploadedAt: list.uploadedAt,
    assignedAt: list.assignedAt ?? null,
    columns: list.headers.columns ?? [],
    ...place(list.rows.filter((row) => !row.deleted)),
    total: leads.length,
    contacted: overview.contacted,
    remaining: steps[0].remaining,
    completed: overview.completed,
    ready,
    currentStep: overview.currentStep,
    nextStep: overview.nextStep,
    nextDueAt: overview.nextDueAt,
    status: steps.some((step) => step.sending) ? 'sending' : ready ? 'ready' : overview.status,
  };
}

/** The file's most common city and state/country, from its columns when the sheet has them. */
function place(rows: ContactRow[]): Pick<FileSummary, 'area' | 'region'> {
  const column = (keys: string[]) =>
    mostCommon(rows.map((row) => keys.map((key) => row.extraData?.[key]).find(Boolean) ?? ''), 1);
  // A location column often holds full street addresses, so only use it when values repeat.
  const location = mostCommon(
    rows.map((row) => row.location),
    Math.max(2, Math.ceil(rows.length / 10)),
  );
  const region = [column(['state', 'province', 'region', 'county']), column(['country'])].filter(Boolean);
  return { area: column(['city', 'town']) ?? location, region: region.length ? region.join(', ') : null };
}

function mostCommon(values: string[], minCount: number): string | null {
  const counts = new Map<string, number>();
  for (const value of values) {
    const text = value.trim();
    if (text) counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  const [top] = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  return top && top[1] >= minCount ? top[0] : null;
}
