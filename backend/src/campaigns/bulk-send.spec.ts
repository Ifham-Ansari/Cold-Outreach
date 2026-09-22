import { bulkStatus, contiguousDoneRow, groupSkips, isDoneFor } from './bulk-send.js';
import type { BulkCampaign } from './campaigns.service.js';
import type { LeadProgress } from './sequence.js';

const lead = (patch: Partial<LeadProgress>): LeadProgress => ({
  state: 'not_started',
  label: '',
  lastStep: null,
  lastSentAt: null,
  nextStep: 'initial',
  dueAt: null,
  eligible: true,
  note: null,
  ...patch,
});

describe('isDoneFor', () => {
  it('is done once the lead got the step or a later one', () => {
    expect(isDoneFor(lead({ state: 'waiting', lastStep: 'initial', nextStep: 'followup_1' }), 'initial')).toBe(true);
    expect(isDoneFor(lead({ state: 'waiting', lastStep: 'followup_2', nextStep: 'followup_3' }), 'followup_1')).toBe(true);
  });

  it('is done when the lead can never get it from this row', () => {
    expect(isDoneFor(lead({ state: 'skipped', note: 'Invalid or missing email' }), 'initial')).toBe(true);
    expect(isDoneFor(lead({ state: 'replied' }), 'followup_1')).toBe(true);
    expect(isDoneFor(lead({ state: 'unsubscribed' }), 'initial')).toBe(true);
  });

  it('is not done while the lead still needs it', () => {
    expect(isDoneFor(lead({ state: 'failed', nextStep: 'initial' }), 'initial')).toBe(false);
    expect(isDoneFor(lead({ state: 'waiting', lastStep: 'initial', nextStep: 'followup_1', eligible: false }), 'followup_1')).toBe(false);
    expect(isDoneFor(lead({ state: 'not_started' }), 'followup_1')).toBe(false);
    expect(isDoneFor(lead({ state: 'sending' }), 'initial')).toBe(false);
    expect(isDoneFor(undefined, 'initial')).toBe(false);
  });
});

describe('contiguousDoneRow', () => {
  it('stops before the first row that still needs the email', () => {
    const done = new Set([101, 102, 103, 104, 106, 107]);
    expect(contiguousDoneRow(101, 107, (row) => done.has(row))).toBe(104);
  });

  it('only looks at rows the run has handled', () => {
    expect(contiguousDoneRow(1, 3, () => true)).toBe(3);
  });

  it('stays before the start row when the first row is not done', () => {
    expect(contiguousDoneRow(101, 200, (row) => row !== 101)).toBe(100);
  });
});

describe('bulkStatus', () => {
  const now = Date.parse('2026-09-21T10:00:00.000Z');
  const campaign = (patch: Partial<BulkCampaign>) => ({ status: 'running', startAt: null, ...patch }) as BulkCampaign;

  it('maps the newest bulk send to what the page shows', () => {
    expect(bulkStatus(undefined, now)).toBe('ready');
    expect(bulkStatus(campaign({ status: 'scheduled', startAt: '2026-09-21T11:00:00.000Z' }), now)).toBe('scheduled');
    expect(bulkStatus(campaign({ status: 'scheduled', startAt: '2026-09-21T09:00:00.000Z' }), now)).toBe('waiting');
    expect(bulkStatus(campaign({ status: 'running' }), now)).toBe('sending');
    expect(bulkStatus(campaign({ status: 'paused' }), now)).toBe('paused');
    expect(bulkStatus(campaign({ status: 'completed' }), now)).toBe('completed');
    expect(bulkStatus(campaign({ status: 'stopped' }), now)).toBe('failed');
    expect(bulkStatus(campaign({ status: 'cancelled' }), now)).toBe('ready');
  });
});

describe('groupSkips', () => {
  it('groups skip reasons and finds when the first waiting lead is due', () => {
    const { groups, nextDueAt } = groupSkips(
      [
        { skipReason: null },
        { skipReason: 'Follow-up 1 is not due until 2026-09-23T10:00:00.000Z' },
        { skipReason: 'Follow-up 1 is not due until 2026-09-22T10:00:00.000Z' },
        { skipReason: 'Duplicate email (Miami.xlsx row 2)' },
      ],
      'followup_1',
    );
    expect(groups).toEqual([
      { reason: 'Follow-up 1 not due yet', count: 2 },
      { reason: 'Duplicate email', count: 1 },
    ]);
    expect(nextDueAt).toBe('2026-09-22T10:00:00.000Z');
  });
});
