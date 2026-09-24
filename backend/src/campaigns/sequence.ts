import type { ContactList, ContactRow } from '../contacts/contacts.service.js';

/** The outreach sequence, in order. Every lead goes through these steps one at a time. */
export const CAMPAIGN_STEPS = ['initial', 'followup_1', 'followup_2', 'followup_3', 'followup_4', 'followup_5'] as const;
export type CampaignStep = (typeof CAMPAIGN_STEPS)[number];
export type FollowupStep = Exclude<CampaignStep, 'initial'>;
export const FOLLOWUP_STEPS = CAMPAIGN_STEPS.slice(1) as FollowupStep[];

/** Outcomes set on the Leads page that take a lead out of the campaign: it gets no emails at all. */
export const OUT_OF_CAMPAIGN_OUTCOMES = ['won', 'lost', 'not_interested', 'out_of_campaign'];
const OUT_OF_CAMPAIGN_LABELS: Record<string, string> = {
  won: 'Won',
  lost: 'Lost',
  not_interested: 'Not interested',
  out_of_campaign: 'Out from campaign',
};

export function isOutOfCampaign(row: { outcome?: string | null }): boolean {
  return OUT_OF_CAMPAIGN_OUTCOMES.includes(row.outcome ?? '');
}

/**
 * The emails written for the sequence: two versions of the initial email, meant
 * for different days of the week, then the five follow-ups. Both versions are the
 * `initial` step, so a lead gets one of them, never both.
 */
export const EMAIL_KEYS = ['initial', 'initial_2', 'followup_1', 'followup_2', 'followup_3', 'followup_4', 'followup_5'] as const;
export type EmailKey = (typeof EMAIL_KEYS)[number];

/** The step of the sequence an email is sent as. */
export function stepOfEmail(email: EmailKey): CampaignStep {
  return email === 'initial_2' ? 'initial' : email;
}

export function emailLabel(email: EmailKey): string {
  if (email === 'initial') return 'Initial email Mon, Thurs, Sat';
  if (email === 'initial_2') return 'Initial email Tues, Wed, Fri';
  return stepLabel(email);
}

/**
 * Days to wait after the previous step was actually sent before each follow-up
 * becomes ready. This is the only place the schedule is defined. Override it
 * with FOLLOWUP_DELAY_DAYS="2,3,5,7,14" (decimals work, e.g. for testing).
 */
const DEFAULT_DELAY_DAYS = [2, 3, 5, 7, 14];

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A step marked `sending` longer than this belongs to a run that was killed
 * mid-send (a single send is capped at 90 s and a run's lease at 320 s).
 */
export const SENDING_STALE_MS = 10 * 60_000;

/** Stored per lead for every step it has been sent (or attempted). */
export interface StepRecord {
  status: 'sending' | 'sent' | 'failed';
  campaignId: string | null;
  attemptedAt: string | null;
  /** When the mail server accepted the email; the next step's timer starts here. */
  sentAt: string | null;
  error: string | null;
}

export type StepHistory = Partial<Record<CampaignStep, StepRecord>>;

export type LeadState =
  | 'not_started'
  | 'waiting'
  | 'ready'
  | 'sending'
  | 'completed'
  | 'failed'
  | 'skipped'
  | 'replied'
  | 'unsubscribed';

export interface LeadProgress {
  state: LeadState;
  /** e.g. "Follow-up 1 ready". */
  label: string;
  /** Last step the lead successfully received. */
  lastStep: CampaignStep | null;
  lastSentAt: string | null;
  /** Step the lead gets next, or null once the sequence is complete. */
  nextStep: CampaignStep | null;
  /** When `nextStep` becomes (or became) ready. Null for the initial email. */
  dueAt: string | null;
  /** Can be selected to receive `nextStep` right now. */
  eligible: boolean;
  note: string | null;
}

export type StepStatus = 'not_started' | 'ready' | 'sending' | 'waiting' | 'sent' | 'completed';

export interface StepSummary {
  step: CampaignStep;
  label: string;
  /** Days after the previous step; null for the initial email. */
  delayDays: number | null;
  /** Leads that get this step: every contactable lead for the initial email, otherwise those who got the previous step. */
  total: number;
  sent: number;
  remaining: number;
  ready: number;
  waiting: number;
  sending: number;
  failed: number;
  /** Earliest time a waiting lead becomes ready. */
  nextDueAt: string | null;
  status: StepStatus;
}

export interface OutreachOverview {
  status: 'not_started' | 'in_progress' | 'completed';
  totalLeads: number;
  contacted: number;
  completed: number;
  /** Furthest step sent to any lead. */
  currentStep: CampaignStep | null;
  /** Step to send next: the earliest one with ready leads, otherwise the next to become ready. */
  nextStep: CampaignStep | null;
  /** When `nextStep` becomes ready; null when it is ready now. */
  nextDueAt: string | null;
  readyCount: number;
}

export function followupDelays(): Record<FollowupStep, number> {
  const override = process.env.FOLLOWUP_DELAY_DAYS?.split(',').map((value) => Number(value.trim()));
  const days =
    override?.length === FOLLOWUP_STEPS.length && override.every((d) => Number.isFinite(d) && d >= 0)
      ? override
      : DEFAULT_DELAY_DAYS;
  return Object.fromEntries(FOLLOWUP_STEPS.map((step, i) => [step, days[i]])) as Record<FollowupStep, number>;
}

export function stepLabel(step: CampaignStep): string {
  return step === 'initial' ? 'Initial email' : `Follow-up ${step.slice(-1)}`;
}

export function schedule() {
  const delays = followupDelays();
  return CAMPAIGN_STEPS.map((step) => ({
    step,
    label: stepLabel(step),
    delayDays: step === 'initial' ? null : delays[step],
  }));
}

export function nextStepAfter(step: CampaignStep | null): CampaignStep | null {
  return CAMPAIGN_STEPS[step === null ? 0 : CAMPAIGN_STEPS.indexOf(step) + 1] ?? null;
}

/** When the step after `step` becomes ready, if `step` was sent at `sentAt`. */
export function dueAfter(step: CampaignStep, sentAt: string): string | null {
  const next = nextStepAfter(step);
  if (!next || next === 'initial') return null;
  return new Date(Date.parse(sentAt) + followupDelays()[next] * DAY_MS).toISOString();
}

// Row statuses written before per-step tracking existed. `followup_N` and
// `completed` come from the earlier automatic follow-up sender.
const LEGACY_STEP_BY_STATUS: Record<string, number> = {
  sent: 0,
  followup_1: 1,
  followup_2: 2,
  followup_3: 3,
  followup_4: 4,
  followup_5: 5,
  completed: 5,
};

/** Every step the lead has been sent, including rows emailed before per-step tracking existed. */
export function stepHistory(row: ContactRow): StepHistory {
  const steps: StepHistory = { ...row.steps };
  if (steps.initial) return steps;
  const legacy = LEGACY_STEP_BY_STATUS[row.status];
  if (legacy !== undefined) {
    for (const step of CAMPAIGN_STEPS.slice(0, legacy + 1)) {
      steps[step] = { status: 'sent', campaignId: null, attemptedAt: row.lastAttemptAt, sentAt: row.lastAttemptAt, error: null };
    }
  } else if (row.status === 'failed') {
    steps.initial = { status: 'failed', campaignId: null, attemptedAt: row.lastAttemptAt, sentAt: null, error: row.error };
  }
  return steps;
}

export function wasEmailed(row: ContactRow): boolean {
  return stepHistory(row).initial?.status === 'sent';
}

export function isStaleSending(record: StepRecord | undefined, now: number): boolean {
  return record?.status === 'sending' && Date.parse(record.attemptedAt ?? '') < now - SENDING_STALE_MS;
}

export function leadKey(listId: string, row: number): string {
  return `${listId}:${row}`;
}

function lastSent(history: StepHistory): CampaignStep | null {
  for (let i = CAMPAIGN_STEPS.length - 1; i >= 0; i--) {
    if (history[CAMPAIGN_STEPS[i]]?.status === 'sent') return CAMPAIGN_STEPS[i];
  }
  return null;
}

function dueAt(row: ContactRow, lastStep: CampaignStep, lastSentAt: string | null): string | null {
  // Saved when the previous step was sent, so changing the schedule later doesn't move leads already waiting.
  if (row.nextFollowupAt && row.currentStage === lastStep) return row.nextFollowupAt;
  return lastSentAt ? dueAfter(lastStep, lastSentAt) : null;
}

const INTERRUPTED_NOTE =
  'Sending was interrupted, so delivery is unknown. Check the Sent folder before sending it again.';

/**
 * Works out where every lead of one sender stands, from the timestamps saved
 * on each lead and the server's clock. `lists` must be in upload order: when
 * the same address is in several files, the earliest row gets each step and
 * the others are skipped, so one address never receives a step twice.
 * `queued` holds the leads waiting in a running campaign, with the step they're about to get.
 */
export function evaluateLeads(
  lists: ContactList[],
  now: number,
  queued: ReadonlyMap<string, CampaignStep> = new Map(),
): Map<string, LeadProgress> {
  const histories = new Map<string, StepHistory>();
  // Which steps each address has received (or is receiving), and from which row.
  const received = new Map<string, Map<CampaignStep, { key: string; where: string }>>();
  for (const list of lists) {
    for (const row of list.rows) {
      const key = leadKey(list.id, row.row);
      const history = stepHistory(row);
      histories.set(key, history);
      for (const step of CAMPAIGN_STEPS) {
        const record = history[step];
        if (record?.status !== 'sent' && !(record?.status === 'sending' && !isStaleSending(record, now))) continue;
        if (!received.has(row.email)) received.set(row.email, new Map());
        received.get(row.email)!.set(step, { key, where: `${list.fileName} row ${row.row}` });
      }
    }
  }

  const owners = new Map<string, { key: string; where: string }>();
  const result = new Map<string, LeadProgress>();
  for (const list of lists) {
    for (const row of list.rows) {
      const key = leadKey(list.id, row.row);
      const history = histories.get(key)!;
      const lastStep = lastSent(history);
      const nextStep = nextStepAfter(lastStep);
      const base = {
        lastStep,
        lastSentAt: lastStep ? (history[lastStep]?.sentAt ?? null) : null,
        nextStep,
        dueAt: null as string | null,
        eligible: false,
        note: null as string | null,
      };
      const set = (state: LeadState, label: string, extra: Partial<LeadProgress> = {}) =>
        result.set(key, { ...base, state, label, ...extra });

      if (row.deleted) {
        set('skipped', 'Deleted', { note: 'Deleted from the lead file' });
        continue;
      }
      if (isOutOfCampaign(row)) {
        set('skipped', OUT_OF_CAMPAIGN_LABELS[row.outcome!], { note: 'Out from campaign (set on the Leads page)' });
        continue;
      }
      if (!row.valid) {
        set('skipped', 'Skipped', { note: 'Invalid or missing email' });
        continue;
      }
      if (row.status === 'unsubscribed') {
        set('unsubscribed', 'Unsubscribed');
        continue;
      }
      if (row.status === 'replied') {
        set('replied', 'Replied');
        continue;
      }
      if (!nextStep) {
        set('completed', 'Completed');
        continue;
      }

      const label = stepLabel(nextStep);
      const due = nextStep === 'initial' || !lastStep ? null : dueAt(row, lastStep, base.lastSentAt);
      const other = received.get(row.email)?.get(nextStep);
      if (other && other.key !== key) {
        set('skipped', 'Skipped', { dueAt: due, note: `${label} already sent to this address (${other.where})` });
        continue;
      }
      const owner = owners.get(`${row.email}|${nextStep}`);
      if (owner && owner.key !== key) {
        set('skipped', 'Skipped', { dueAt: due, note: `Duplicate email (${owner.where})` });
        continue;
      }
      owners.set(`${row.email}|${nextStep}`, { key, where: `${list.fileName} row ${row.row}` });

      const record = history[nextStep];
      if (queued.get(key) === nextStep || (record?.status === 'sending' && !isStaleSending(record, now))) {
        set('sending', `${label} sending`, { dueAt: due });
        continue;
      }
      const isDue = due === null || Date.parse(due) <= now;
      if (record?.status === 'failed' || record?.status === 'sending') {
        const note = record.status === 'failed' ? record.error : INTERRUPTED_NOTE;
        set('failed', `${label} failed`, { dueAt: due, eligible: isDue, note });
      } else if (nextStep === 'initial') {
        set('not_started', 'Not started', { eligible: true });
      } else if (isDue) {
        set('ready', `${label} ready`, { dueAt: due, eligible: true });
      } else {
        set('waiting', lastStep === 'initial' ? 'Initial email sent' : `${stepLabel(lastStep!)} sent`, { dueAt: due });
      }
    }
  }
  return result;
}

export interface EvaluatedLead {
  row: ContactRow;
  history: StepHistory;
  progress: LeadProgress;
}

/** Pairs each row of `lists` with its progress, in order. Deleted rows are left out. */
export function evaluatedRows(lists: ContactList[], progress: Map<string, LeadProgress>): EvaluatedLead[] {
  return lists.flatMap((list) =>
    list.rows.filter((row) => !row.deleted).map((row) => ({ row, history: stepHistory(row), progress: progress.get(leadKey(list.id, row.row))! })),
  );
}

export function summarizeSteps(leads: EvaluatedLead[]): StepSummary[] {
  const delays = followupDelays();
  return CAMPAIGN_STEPS.map((step): StepSummary => {
    const sent = leads.filter((lead) => lead.history[step]?.status === 'sent').length;
    const pending = leads.filter(
      (lead) => lead.progress.nextStep === step && ['not_started', 'ready', 'waiting', 'sending', 'failed'].includes(lead.progress.state),
    );
    const count = (predicate: (lead: EvaluatedLead) => boolean) => pending.filter(predicate).length;
    const ready = count((lead) => lead.progress.eligible);
    const waiting = count((lead) => !lead.progress.eligible && lead.progress.state !== 'sending');
    const sending = count((lead) => lead.progress.state === 'sending');
    const dueTimes = pending
      .filter((lead) => !lead.progress.eligible && lead.progress.state !== 'sending' && lead.progress.dueAt)
      .map((lead) => lead.progress.dueAt!)
      .sort();
    const total = sent + pending.length;
    const status: StepStatus =
      sending ? 'sending'
      : ready ? 'ready'
      : waiting ? 'waiting'
      : total && sent === total ? (step === 'followup_5' ? 'completed' : 'sent')
      : 'not_started';
    return {
      step,
      label: stepLabel(step),
      delayDays: step === 'initial' ? null : delays[step],
      total,
      sent,
      remaining: pending.length,
      ready,
      waiting,
      sending,
      failed: count((lead) => lead.progress.state === 'failed'),
      nextDueAt: dueTimes[0] ?? null,
      status,
    };
  });
}

export function summarizeOverview(leads: EvaluatedLead[], steps: StepSummary[]): OutreachOverview {
  const followups = steps.filter((s) => s.step !== 'initial');
  const readyStep = followups.find((s) => s.ready > 0);
  const waitingStep = followups
    .filter((s) => s.nextDueAt)
    .sort((a, b) => a.nextDueAt!.localeCompare(b.nextDueAt!))[0];
  const initial = steps[0];
  const next = readyStep ?? waitingStep ?? (initial.ready > 0 ? initial : undefined);
  const currentStep = [...steps].reverse().find((s) => s.sent > 0)?.step ?? null;
  const completed = leads.filter((lead) => lead.progress.state === 'completed').length;
  const active = steps.some((s) => s.remaining > 0);
  return {
    status: !currentStep ? 'not_started' : !active && completed > 0 ? 'completed' : 'in_progress',
    totalLeads: leads.length,
    contacted: initial.sent,
    completed,
    currentStep,
    nextStep: next?.step ?? null,
    nextDueAt: next && next.ready === 0 ? next.nextDueAt : null,
    readyCount: next?.ready ?? 0,
  };
}

/** Why a lead can't be sent `step` right now, or null when it can. */
export function ineligibleReason(progress: LeadProgress | undefined, step: CampaignStep): string | null {
  if (!progress) return 'Lead is not in a file assigned to this sender';
  if (progress.nextStep === step && progress.eligible) return null;
  const label = stepLabel(step);
  if (progress.state === 'skipped') return progress.note ?? 'Skipped';
  if (progress.state === 'replied') return 'Marked as replied';
  if (progress.state === 'unsubscribed') return 'Unsubscribed';
  if (progress.nextStep === null || CAMPAIGN_STEPS.indexOf(progress.nextStep) > CAMPAIGN_STEPS.indexOf(step)) {
    return `${label} was already sent`;
  }
  if (progress.nextStep !== step) return `${stepLabel(progress.nextStep)} has not been sent yet`;
  if (progress.state === 'sending') return `${label} is already being sent`;
  return `${label} is not due until ${progress.dueAt}`;
}
