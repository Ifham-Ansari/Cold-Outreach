import type { ContactList, ContactRow } from '../contacts/contacts.service.js';
import {
  type CampaignStep,
  dueAfter,
  EMAIL_KEYS,
  emailLabel,
  evaluatedRows,
  evaluateLeads,
  followupDelays,
  ineligibleReason,
  leadKey,
  SENDING_STALE_MS,
  summarizeOverview,
  summarizeSteps,
  stepOfEmail,
  wasEmailed,
} from './sequence.js';

describe('emails of the sequence', () => {
  it('has two versions of the initial email, both sent as the initial step', () => {
    expect(EMAIL_KEYS.map(emailLabel)).toEqual([
      'Initial email Mon, Thurs, Sat',
      'Initial email Tues, Wed, Fri',
      'Follow-up 1',
      'Follow-up 2',
      'Follow-up 3',
      'Follow-up 4',
      'Follow-up 5',
    ]);
    expect(EMAIL_KEYS.map(stepOfEmail)).toEqual(['initial', 'initial', 'followup_1', 'followup_2', 'followup_3', 'followup_4', 'followup_5']);
  });
});

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse('2026-09-21T16:00:00.000Z');
const at = (ms: number) => new Date(ms).toISOString();

function lead(row: number, email = `lead${row}@x.com`, extra: Partial<ContactRow> = {}): ContactRow {
  return {
    row,
    businessName: `Biz ${row}`,
    location: 'Miami',
    email,
    valid: email.includes('@'),
    status: 'pending',
    currentStage: null,
    nextFollowupAt: null,
    steps: {},
    lastAttemptAt: null,
    error: null,
    ...extra,
  };
}

function file(id: string, rows: ContactRow[]): ContactList {
  return {
    id,
    fileName: `${id}.xlsx`,
    sheetName: 'Sheet1',
    uploadedAt: at(T0),
    headers: { businessName: 'Name', location: 'City', email: 'Email', columns: ['Name', 'City', 'Email'] },
    assignedSenderId: 'acc',
    assignedAt: at(T0),
    rows,
  };
}

/** Does what CampaignsService.saveSent does to a lead. */
function send(row: ContactRow, step: CampaignStep, sentAtMs: number) {
  const sentAt = at(sentAtMs);
  row.steps = { ...row.steps, [step]: { status: 'sent', campaignId: 'c', attemptedAt: sentAt, sentAt, error: null } };
  if (step === 'initial') row.status = 'sent';
  row.currentStage = step;
  row.nextFollowupAt = dueAfter(step, sentAt);
  row.lastAttemptAt = sentAt;
}

function progressOf(list: ContactList, now: number, rowNumber = 1) {
  return evaluateLeads([list], now).get(leadKey(list.id, rowNumber))!;
}

describe('campaign sequence timing', () => {
  it('starts the timeline only when the initial email is actually sent', () => {
    const list = file('miami', [lead(1)]);
    expect(progressOf(list, T0 + 30 * DAY)).toMatchObject({ state: 'not_started', nextStep: 'initial', eligible: true, dueAt: null });

    send(list.rows[0], 'initial', T0);
    expect(progressOf(list, T0)).toMatchObject({
      state: 'waiting',
      label: 'Initial email sent',
      nextStep: 'followup_1',
      dueAt: at(T0 + 2 * DAY),
      eligible: false,
    });
  });

  it('makes follow-up 1 ready exactly 2 days after the initial email, never before', () => {
    const list = file('miami', [lead(1)]);
    send(list.rows[0], 'initial', T0);
    expect(progressOf(list, T0 + 2 * DAY - 1).eligible).toBe(false);
    expect(progressOf(list, T0 + 2 * DAY)).toMatchObject({ state: 'ready', label: 'Follow-up 1 ready', eligible: true });
  });

  it('times each follow-up from the actual send time of the previous one', () => {
    const list = file('miami', [lead(1)]);
    const row = list.rows[0];
    send(row, 'initial', T0);
    // Follow-up 1 became ready on day 2 but was only sent on day 5.
    const fu1SentAt = T0 + 5 * DAY + 3 * 60 * 60 * 1000;
    send(row, 'followup_1', fu1SentAt);
    expect(progressOf(list, fu1SentAt)).toMatchObject({ nextStep: 'followup_2', dueAt: at(fu1SentAt + 3 * DAY), state: 'waiting' });
    expect(progressOf(list, fu1SentAt + 3 * DAY - 1).eligible).toBe(false);
    expect(progressOf(list, fu1SentAt + 3 * DAY).eligible).toBe(true);
  });

  it('follows the 2 / 3 / 5 / 7 / 14 day schedule through to completed', () => {
    const list = file('miami', [lead(1)]);
    const row = list.rows[0];
    let now = T0;
    send(row, 'initial', now);
    const expected: [CampaignStep, number][] = [
      ['followup_1', 2],
      ['followup_2', 3],
      ['followup_3', 5],
      ['followup_4', 7],
      ['followup_5', 14],
    ];
    for (const [step, days] of expected) {
      const progress = progressOf(list, now);
      expect(progress).toMatchObject({ nextStep: step, dueAt: at(now + days * DAY), eligible: false });
      now += days * DAY + 60_000;
      expect(progressOf(list, now)).toMatchObject({ nextStep: step, state: 'ready', eligible: true });
      send(row, step, now);
    }
    expect(progressOf(list, now + 365 * DAY)).toMatchObject({ state: 'completed', nextStep: null, eligible: false });
  });

  it('keeps failed sends retryable and not counted as sent', () => {
    const list = file('miami', [lead(1)]);
    const row = list.rows[0];
    send(row, 'initial', T0);
    row.steps!.followup_1 = { status: 'failed', campaignId: 'c', attemptedAt: at(T0 + 3 * DAY), sentAt: null, error: 'Mailbox full' };
    const progress = progressOf(list, T0 + 3 * DAY);
    expect(progress).toMatchObject({ state: 'failed', nextStep: 'followup_1', eligible: true, note: 'Mailbox full' });
    expect(progress.lastStep).toBe('initial');
  });

  it('calculates eligibility per lead, so leads can be at different stages', () => {
    const list = file('miami', [lead(1), lead(2), lead(3)]);
    send(list.rows[0], 'initial', T0);
    send(list.rows[1], 'initial', T0);
    send(list.rows[1], 'followup_1', T0 + 2 * DAY);
    const progress = evaluateLeads([list], T0 + 2 * DAY);
    expect(progress.get(leadKey('miami', 1))).toMatchObject({ nextStep: 'followup_1', state: 'ready' });
    expect(progress.get(leadKey('miami', 2))).toMatchObject({ nextStep: 'followup_2', state: 'waiting' });
    expect(progress.get(leadKey('miami', 3))).toMatchObject({ nextStep: 'initial', state: 'not_started' });
  });

  it('never offers a lead a step it already received, or one it is not due for', () => {
    const list = file('miami', [lead(1)]);
    send(list.rows[0], 'initial', T0);
    send(list.rows[0], 'followup_1', T0 + 2 * DAY);
    const progress = progressOf(list, T0 + 2 * DAY);
    expect(ineligibleReason(progress, 'initial')).toBe('Initial email was already sent');
    expect(ineligibleReason(progress, 'followup_1')).toBe('Follow-up 1 was already sent');
    expect(ineligibleReason(progress, 'followup_2')).toMatch(/not due until/);
    expect(ineligibleReason(progress, 'followup_3')).toBe('Follow-up 2 has not been sent yet');
    expect(ineligibleReason(progressOf(list, T0 + 5 * DAY), 'followup_2')).toBeNull();
  });

  it('sends each step once per address when the same lead is in several files', () => {
    const first = file('miami', [lead(1, 'same@x.com')]);
    const second = file('dallas', [lead(1, 'same@x.com')]);
    send(first.rows[0], 'initial', T0);
    let progress = evaluateLeads([first, second], T0);
    expect(progress.get(leadKey('dallas', 1))).toMatchObject({ state: 'skipped', eligible: false });
    expect(progress.get(leadKey('dallas', 1))!.note).toMatch(/already sent to this address \(miami.xlsx row 1\)/);

    // Both got the initial email (e.g. sent from the Campaigns page); only one gets follow-up 1.
    send(second.rows[0], 'initial', T0);
    progress = evaluateLeads([first, second], T0 + 2 * DAY);
    expect(progress.get(leadKey('miami', 1))).toMatchObject({ state: 'ready', eligible: true });
    expect(progress.get(leadKey('dallas', 1))).toMatchObject({ state: 'skipped', eligible: false });
  });

  it('excludes invalid, replied and unsubscribed leads', () => {
    const list = file('miami', [lead(1, 'not-an-email'), lead(2), lead(3)]);
    send(list.rows[1], 'initial', T0);
    list.rows[1].status = 'replied';
    list.rows[2].status = 'unsubscribed';
    const progress = evaluateLeads([list], T0 + 10 * DAY);
    expect(progress.get(leadKey('miami', 1))).toMatchObject({ state: 'skipped', eligible: false });
    expect(progress.get(leadKey('miami', 2))).toMatchObject({ state: 'replied', eligible: false });
    expect(progress.get(leadKey('miami', 3))).toMatchObject({ state: 'unsubscribed', eligible: false });
  });

  it('shows leads waiting in a running campaign as sending, not eligible', () => {
    const list = file('miami', [lead(1)]);
    send(list.rows[0], 'initial', T0);
    const queued = new Map([[leadKey('miami', 1), 'followup_1' as const]]);
    expect(evaluateLeads([list], T0 + 3 * DAY, queued).get(leadKey('miami', 1))).toMatchObject({
      state: 'sending',
      eligible: false,
    });
  });

  it('treats a send cut off mid-way as failed once it is stale, so it can be retried by hand', () => {
    const list = file('miami', [lead(1)]);
    send(list.rows[0], 'initial', T0);
    const attemptedAt = T0 + 3 * DAY;
    list.rows[0].steps!.followup_1 = { status: 'sending', campaignId: 'c', attemptedAt: at(attemptedAt), sentAt: null, error: null };
    expect(progressOf(list, attemptedAt + 1000)).toMatchObject({ state: 'sending', eligible: false });
    expect(progressOf(list, attemptedAt + SENDING_STALE_MS + 1000)).toMatchObject({ state: 'failed', eligible: true });
  });

  it('reads rows emailed before per-step tracking existed', () => {
    const list = file('miami', [lead(1, 'old@x.com', { status: 'sent', steps: undefined, lastAttemptAt: at(T0) })]);
    expect(wasEmailed(list.rows[0])).toBe(true);
    expect(progressOf(list, T0 + 2 * DAY)).toMatchObject({ lastStep: 'initial', nextStep: 'followup_1', state: 'ready' });
  });
});

describe('schedule configuration', () => {
  afterEach(() => {
    delete process.env.FOLLOWUP_DELAY_DAYS;
  });

  it('defaults to 2, 3, 5, 7 and 14 days', () => {
    expect(followupDelays()).toEqual({ followup_1: 2, followup_2: 3, followup_3: 5, followup_4: 7, followup_5: 14 });
  });

  it('can be overridden, and ignores invalid overrides', () => {
    process.env.FOLLOWUP_DELAY_DAYS = '1, 1, 2, 3, 0.5';
    expect(followupDelays()).toEqual({ followup_1: 1, followup_2: 1, followup_3: 2, followup_4: 3, followup_5: 0.5 });
    process.env.FOLLOWUP_DELAY_DAYS = '1,2';
    expect(followupDelays().followup_1).toBe(2);
  });

  it('does not move leads already waiting when the schedule changes', () => {
    const list = file('miami', [lead(1)]);
    send(list.rows[0], 'initial', T0);
    process.env.FOLLOWUP_DELAY_DAYS = '10,3,5,7,14';
    expect(progressOf(list, T0 + 2 * DAY)).toMatchObject({ dueAt: at(T0 + 2 * DAY), state: 'ready' });
  });
});

describe('campaign summary', () => {
  it('counts totals, sent and remaining per step and picks the next follow-up', () => {
    const list = file('miami', [lead(1), lead(2), lead(3), lead(4), lead(5, 'bad')]);
    const [a, b, c] = list.rows;
    send(a, 'initial', T0);
    send(b, 'initial', T0);
    send(c, 'initial', T0 + DAY);
    send(a, 'followup_1', T0 + 2 * DAY);

    const now = T0 + 2 * DAY + 60_000;
    const leads = evaluatedRows([list], evaluateLeads([list], now));
    const steps = summarizeSteps(leads);
    expect(steps[0]).toMatchObject({ step: 'initial', total: 4, sent: 3, remaining: 1, ready: 1, status: 'ready' });
    expect(steps[1]).toMatchObject({
      step: 'followup_1',
      delayDays: 2,
      total: 3,
      sent: 1,
      remaining: 2,
      ready: 1,
      waiting: 1,
      nextDueAt: at(T0 + 3 * DAY),
      status: 'ready',
    });
    expect(steps[2]).toMatchObject({ step: 'followup_2', total: 1, sent: 0, remaining: 1, waiting: 1, status: 'waiting' });
    expect(steps[3]).toMatchObject({ total: 0, status: 'not_started' });

    expect(summarizeOverview(leads, steps)).toMatchObject({
      status: 'in_progress',
      totalLeads: 5,
      contacted: 3,
      currentStep: 'followup_1',
      nextStep: 'followup_1',
      nextDueAt: null,
      readyCount: 1,
    });
  });

  it('counts down to the next follow-up when none is ready', () => {
    const list = file('miami', [lead(1)]);
    send(list.rows[0], 'initial', T0);
    const leads = evaluatedRows([list], evaluateLeads([list], T0 + DAY));
    const overview = summarizeOverview(leads, summarizeSteps(leads));
    expect(overview).toMatchObject({ nextStep: 'followup_1', nextDueAt: at(T0 + 2 * DAY), readyCount: 0 });
  });
});
