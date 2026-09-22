import type { BulkCampaign } from './campaigns.service.js';
import { CAMPAIGN_STEPS, type CampaignStep, type LeadProgress, stepLabel } from './sequence.js';

export type BulkStatus = 'ready' | 'scheduled' | 'waiting' | 'sending' | 'paused' | 'completed' | 'failed';

/**
 * Whether a lead needs nothing more for `step`: it got it (or a later step), or
 * it can never get it from this row (invalid or duplicate address, replied,
 * unsubscribed). A lead whose send failed, isn't due yet, or hasn't had the
 * previous step still needs it.
 */
export function isDoneFor(progress: LeadProgress | undefined, step: CampaignStep): boolean {
  if (!progress) return false;
  if (progress.lastStep && CAMPAIGN_STEPS.indexOf(progress.lastStep) >= CAMPAIGN_STEPS.indexOf(step)) return true;
  return progress.state === 'skipped' || progress.state === 'replied' || progress.state === 'unsubscribed';
}

/**
 * The last row of a run started at `fromRow` up to which every row is done,
 * looking only at rows the run has handled (up to `throughRow`). It stops before
 * the first row that still needs the email, such as a failed send, so starting
 * the next run after it never skips that lead.
 */
export function contiguousDoneRow(fromRow: number, throughRow: number, isDone: (row: number) => boolean): number {
  let last = fromRow - 1;
  for (let row = fromRow; row <= throughRow && isDone(row); row++) last = row;
  return last;
}

/** Key of a Last Sent Row: one per lead file and step. */
export function lastSentKey(listId: string, step: CampaignStep): string {
  return `${listId}:${step}`;
}

/** What the Bulk Send page shows for a sender, from its newest bulk send. */
export function bulkStatus(campaign: BulkCampaign | undefined, now: number): BulkStatus {
  if (!campaign) return 'ready';
  switch (campaign.status) {
    case 'scheduled':
      return Date.parse(campaign.startAt ?? '') > now ? 'scheduled' : 'waiting';
    case 'running':
      return 'sending';
    case 'paused':
      return 'paused';
    case 'completed':
      return 'completed';
    case 'cancelled':
      return 'ready';
    default:
      return 'failed';
  }
}

export interface SkipGroup {
  reason: string;
  count: number;
}

/** Why rows of a planned range are skipped, grouped, e.g. "Follow-up 1 not due yet: 12". */
export function groupSkips(queue: { skipReason: string | null }[], step: CampaignStep): { groups: SkipGroup[]; nextDueAt: string | null } {
  const counts = new Map<string, number>();
  let nextDueAt: string | null = null;
  for (const { skipReason } of queue) {
    if (!skipReason) continue;
    const due = /is not due until (\S+)$/.exec(skipReason)?.[1];
    if (due && (!nextDueAt || due < nextDueAt)) nextDueAt = due;
    const reason = due ? `${stepLabel(step)} not due yet` : skipReason.replace(/ \(.*\)$/, '');
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return { groups: [...counts].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count), nextDueAt };
}
