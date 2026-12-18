import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import ExcelJS from 'exceljs';
import { MongoClient } from 'mongodb';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { CampaignRunner } from '../src/campaigns/campaign-runner.js';
import { CampaignsService } from '../src/campaigns/campaigns.service.js';
import { closeDatabase } from '../src/common/database.js';
import { MailerService, type SmtpCredentials } from '../src/common/mailer.service.js';

/*
 * The whole outreach flow over HTTP, against a throwaway MongoDB and a fake
 * mail server. The clock is faked: `travel()` moves it forward, and the pause
 * between emails passes instantly by moving the clock too. The runner that
 * sends campaigns on its own is switched off: each test calls `run()` itself,
 * to control exactly when emails go out (runner.e2e-spec.ts covers the runner).
 */

vi.mock('node:timers/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:timers/promises')>();
  return {
    ...actual,
    setTimeout: (ms: number, value?: unknown, options?: { signal?: AbortSignal }) => {
      // Send timeouts (90 s) stay real; they are aborted as soon as the send finishes.
      if (ms >= 60_000) return actual.setTimeout(ms, value, options);
      vi.setSystemTime(Date.now() + ms);
      return Promise.resolve(value);
    },
  };
});

const DAY = 24 * 60 * 60 * 1000;
const START = Date.parse('2026-09-21T16:00:00.000Z');

interface SentEmail {
  to: string;
  subject: string;
  text: string;
}

const outbox: SentEmail[] = [];
const rejected = new Set<string>();
/** The mailbox login used for each connection, and the From header of each email. */
const logins: { email: string; password: string }[] = [];
const fromHeaders: unknown[] = [];
/** Runs right after an email to this address is accepted, e.g. to click Pause in the middle of a run. */
const afterSend = new Map<string, () => Promise<unknown>>();
const fakeMailer = {
  createTransport: ({ email, password }: SmtpCredentials) => {
    logins.push({ email, password });
    return {
      sendMail: async (message: SentEmail & { from: unknown }) => {
        if (rejected.has(message.to)) {
          throw Object.assign(new Error('Mailbox unavailable'), { code: 'EENVELOPE', responseCode: 550, response: '550 Mailbox unavailable' });
        }
        outbox.push({ to: message.to, subject: message.subject, text: message.text });
        fromHeaders.push(message.from);
        await afterSend.get(message.to)?.();
        return { messageId: `<${outbox.length}@test>` };
      },
      close: () => undefined,
    };
  },
  verify: async ({ email, password }: SmtpCredentials) => {
    logins.push({ email, password });
  },
};

let mongo: MongoMemoryReplSet;
let app: INestApplication;

async function startApp() {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(MailerService)
    .useValue(fakeMailer)
    .overrideProvider(CampaignRunner)
    .useValue({})
    .compile();
  app = moduleRef.createNestApplication();
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.init();
}

async function token() {
  const res = await request(app.getHttpServer())
    .post('/api/auth/login')
    .send({ username: 'tester', password: 'secret' })
    .expect(201);
  return `Bearer ${res.body.token}`;
}

async function get(path: string, status = 200) {
  const res = await request(app.getHttpServer()).get(`/api${path}`).set('Authorization', await token());
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body;
}

async function post(path: string, body: object = {}, status = 201) {
  const res = await request(app.getHttpServer()).post(`/api${path}`).set('Authorization', await token()).send(body);
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body;
}

async function upload(fileName: string, rows: string[][], header = ['Business Name', 'City', 'State', 'Email']) {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('Leads').addRows([header, ...rows]);
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  const res = await request(app.getHttpServer())
    .post('/api/contacts/upload')
    .set('Authorization', await token())
    .attach('file', buffer, fileName);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; total: number };
}

function travel(ms: number) {
  vi.setSystemTime(Date.now() + ms);
}

/** One run of a campaign, as the runner does it. */
function run(campaignId: string) {
  return app.get(CampaignsService).run(campaignId);
}

/** Runs the campaign like the runner does, until it finishes. */
async function runToEnd(campaignId: string) {
  for (let i = 0; i < 20; i++) {
    const { campaign, retryAfterMs } = await run(campaignId);
    if (campaign.status !== 'running') return campaign;
    travel(retryAfterMs ?? 0);
  }
  throw new Error('Campaign did not finish');
}

const content = (step: string) => ({
  subject: `${step} for {{business_name}}`,
  body: `Hi {{business_name|there}} in {{city}}, this is ${step}.`,
  attachmentId: null,
  delaySeconds: 5,
});

async function sendStep(accountId: string, step: string, leads: { listId: string; row: number }[]) {
  const campaign = await post('/campaigns/step', { accountId, step, leads, ...content(step) });
  return runToEnd(campaign.id);
}

async function fileRows(accountId: string, listId: string) {
  return (await get(`/outreach/${accountId}/files/${listId}`)).rows as {
    row: number;
    email: string;
    steps: Record<string, { status: string; sentAt: string | null }>;
    nextFollowupAt: string | null;
    progress: { state: string; nextStep: string | null; dueAt: string | null; eligible: boolean };
  }[];
}

beforeAll(async () => {
  vi.setSystemTime(START);
  // A replica set, as on Atlas: lead files are kept in memory through the change stream.
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  Object.assign(process.env, {
    MONGODB_URI: mongo.getUri(),
    MONGODB_DB: 'outreach-e2e',
    AUTH_USERNAME: 'tester',
    AUTH_PASSWORD: 'secret',
    AUTH_SECRET: 'e2e-auth-secret',
    ENCRYPTION_KEY: 'e2e-encryption-key',
  });
  delete process.env.FOLLOWUP_DELAY_DAYS;
  await startApp();
}, 180_000);

afterAll(async () => {
  await app?.close();
  await closeDatabase();
  await mongo?.stop();
  vi.useRealTimers();
});

describe('email-specific outreach with manual follow-ups', () => {
  let accountA: string;
  let accountB: string;
  let miami: string;
  let dallas: string;

  it('keeps the existing import and whole-file assignment working', async () => {
    accountA = (await post('/accounts', { provider: 'custom', fromName: 'Alice', email: 'a@company.com', password: 'x', host: 'smtp.test', port: 465 })).id;
    accountB = (await post('/accounts', { provider: 'custom', fromName: 'Bob', email: 'b@company.com', password: 'x', host: 'smtp.test', port: 465 })).id;

    miami = (
      await upload('Miami Salons.xlsx', [
        ['Salon One', 'Miami', 'FL', 'one@miami.com'],
        ['Salon Two', 'Miami', 'FL', 'two@miami.com'],
        ['Salon Three', 'Miami', 'FL', 'three@miami.com'],
        ['No Email Salon', 'Miami', 'FL', 'not-an-email'],
        ['Shared Salon', 'Miami', 'FL', 'shared@x.com'],
      ])
    ).id;
    dallas = (
      await upload('Dallas Salons.xlsx', [
        ['Salon Four', 'Dallas', 'TX', 'four@dallas.com'],
        ['Salon Five', 'Dallas', 'TX', 'five@dallas.com'],
        ['Shared Salon', 'Dallas', 'TX', 'shared@x.com'],
      ])
    ).id;

    await post(`/contacts/${miami}/sender`, { accountId: accountA });
    const summaries = await get('/contacts');
    const miamiSummary = summaries.find((list: { id: string }) => list.id === miami);
    expect(miamiSummary).toMatchObject({ assignedSenderId: accountA, total: 5 });
    expect(Date.parse(miamiSummary.assignedAt)).toBe(Date.now());
  });

  it("shows a sender's assigned files and supports several files per sender", async () => {
    let page = await get(`/outreach/${accountA}`);
    expect(page.account.email).toBe('a@company.com');
    expect(page.files.map((f: { fileName: string }) => f.fileName)).toEqual(['Miami Salons.xlsx']);
    expect(page.files[0]).toMatchObject({ area: 'Miami', region: 'FL', total: 5, contacted: 0, remaining: 4, status: 'not_started' });
    expect(page.overview).toMatchObject({ status: 'not_started', currentStep: null, nextStep: 'initial', readyCount: 4 });

    await post(`/contacts/${dallas}/sender`, { accountId: accountA });
    page = await get(`/outreach/${accountA}`);
    expect(page.files.map((f: { fileName: string }) => f.fileName)).toEqual(['Miami Salons.xlsx', 'Dallas Salons.xlsx']);
    // shared@x.com is in both files; only its first row can be emailed.
    expect(page.steps[0]).toMatchObject({ step: 'initial', total: 6, sent: 0, remaining: 6, ready: 6, status: 'ready' });
    expect(page.steps.slice(1).every((s: { status: string }) => s.status === 'not_started')).toBe(true);
    expect((await get(`/outreach/${accountB}`)).files).toEqual([]);

    const eligible = (await get(`/outreach/${accountA}/eligible?step=initial`)).leads;
    expect(eligible.map((l: { email: string }) => l.email)).toEqual([
      'one@miami.com',
      'two@miami.com',
      'three@miami.com',
      'shared@x.com',
      'four@dallas.com',
      'five@dallas.com',
    ]);
  });

  it('refuses follow-ups before the initial email', async () => {
    const res = await post(
      '/campaigns/step',
      { accountId: accountA, step: 'followup_1', leads: [{ listId: miami, row: 1 }], ...content('Follow-up 1') },
      400,
    );
    expect(res.message).toMatch(/None of the selected leads/);
  });

  it('starts each lead’s timeline when its initial email is actually sent, and keeps failures retryable', async () => {
    rejected.add('three@miami.com');
    const sentAt = Date.now();
    const campaign = await sendStep(accountA, 'initial', [1, 2, 3, 5].map((row) => ({ listId: miami, row })));
    expect(campaign).toMatchObject({ status: 'completed', step: 'initial', sent: 3, failed: 1, fromRow: null });
    expect(outbox.map((m) => m.to)).toEqual(['one@miami.com', 'two@miami.com', 'shared@x.com']);
    expect(outbox[0]).toMatchObject({ subject: 'initial for Salon One', text: 'Hi Salon One in Miami, this is initial.' });

    const rows = await fileRows(accountA, miami);
    const one = rows[0];
    expect(Date.parse(one.steps.initial.sentAt!)).toBeGreaterThanOrEqual(sentAt);
    expect(one.progress).toMatchObject({ state: 'waiting', nextStep: 'followup_1', eligible: false });
    expect(one.progress.dueAt).toBe(new Date(Date.parse(one.steps.initial.sentAt!) + 2 * DAY).toISOString());
    expect(one.nextFollowupAt).toBe(one.progress.dueAt);
    expect(rows[2].steps.initial.status).toBe('failed');
    expect(rows[2].progress).toMatchObject({ state: 'failed', nextStep: 'initial', eligible: true });
    rejected.clear();

    const dallasRows = await fileRows(accountA, dallas);
    expect(dallasRows[2].progress).toMatchObject({ state: 'skipped', eligible: false });
  });

  it('keeps follow-up 1 waiting until 2 days have passed', async () => {
    const page = await get(`/outreach/${accountA}`);
    expect(page.steps[1]).toMatchObject({ step: 'followup_1', total: 3, ready: 0, waiting: 3, status: 'waiting' });
    expect(page.overview).toMatchObject({ currentStep: 'initial', nextStep: 'followup_1', readyCount: 0 });
    expect(Date.parse(page.overview.nextDueAt)).toBeGreaterThan(Date.now() + 2 * DAY - 60_000);
    expect((await get(`/outreach/${accountA}/eligible?step=followup_1`)).leads).toEqual([]);

    travel(2 * DAY - 60_000);
    expect((await get(`/outreach/${accountA}/eligible?step=followup_1`)).leads).toEqual([]);
    await post(
      '/campaigns/step',
      { accountId: accountA, step: 'followup_1', leads: [{ listId: miami, row: 1 }], ...content('Follow-up 1') },
      400,
    );
  });

  it('shows follow-up 1 as ready once due, and sends it only to the selected leads', async () => {
    travel(5 * 60_000);
    const page = await get(`/outreach/${accountA}`);
    expect(page.steps[1]).toMatchObject({ ready: 3, status: 'ready' });
    expect(page.overview).toMatchObject({ nextStep: 'followup_1', nextDueAt: null, readyCount: 3 });
    const eligible = (await get(`/outreach/${accountA}/eligible?step=followup_1`)).leads;
    expect(eligible.map((l: { email: string }) => l.email)).toEqual(['one@miami.com', 'two@miami.com', 'shared@x.com']);

    // A few hours later, only one lead is selected.
    travel(5 * 60 * 60 * 1000);
    outbox.length = 0;
    const fu1SentAt = Date.now();
    const campaign = await sendStep(accountA, 'followup_1', [{ listId: miami, row: 1 }]);
    expect(campaign).toMatchObject({ status: 'completed', step: 'followup_1', sent: 1 });
    expect(outbox).toEqual([{ to: 'one@miami.com', subject: 'followup_1 for Salon One', text: 'Hi Salon One in Miami, this is followup_1.' }]);

    const [one, two] = await fileRows(accountA, miami);
    expect(Date.parse(one.steps.followup_1.sentAt!)).toBeGreaterThanOrEqual(fu1SentAt);
    // Follow-up 2's timer starts from follow-up 1's actual send time.
    expect(one.progress).toMatchObject({
      nextStep: 'followup_2',
      state: 'waiting',
      dueAt: new Date(Date.parse(one.steps.followup_1.sentAt!) + 3 * DAY).toISOString(),
    });
    expect(two.progress).toMatchObject({ nextStep: 'followup_1', state: 'ready' });
  });

  it('never sends the same step to a lead twice', async () => {
    outbox.length = 0;
    await post(
      '/campaigns/step',
      { accountId: accountA, step: 'followup_1', leads: [{ listId: miami, row: 1 }], ...content('Follow-up 1') },
      400,
    );
    await post(
      '/campaigns/step',
      { accountId: accountA, step: 'initial', leads: [{ listId: miami, row: 1 }], ...content('Initial') },
      400,
    );

    // Selecting an already-sent lead with a ready one only sends to the ready one.
    const started = await post('/campaigns/step', {
      accountId: accountA,
      step: 'followup_1',
      leads: [
        { listId: miami, row: 1 },
        { listId: miami, row: 2 },
      ],
      ...content('followup_1'),
    });
    expect(started).toMatchObject({ total: 2, toSend: 1 });
    // One campaign per sender at a time.
    await post('/campaigns/step', { accountId: accountA, step: 'followup_1', leads: [{ listId: miami, row: 5 }], ...content('x') }, 409);
    const campaign = await runToEnd(started.id);
    expect(campaign).toMatchObject({ sent: 1, skipped: 1 });
    expect(outbox.map((m) => m.to)).toEqual(['two@miami.com']);

    // The existing range campaign also skips leads that are already in the sequence.
    await post('/campaigns', { accountId: accountA, listId: miami, fromRow: 1, toRow: 2, skipAlreadySent: true, ...content('x') }, 400);
  });

  it('runs one lead through follow-ups 2–5 to completed, each timed from the previous send', async () => {
    const delays: [string, number][] = [
      ['followup_2', 3],
      ['followup_3', 5],
      ['followup_4', 7],
      ['followup_5', 14],
    ];
    for (const [step, days] of delays) {
      let [one] = await fileRows(accountA, miami);
      const previousSentAt = Date.parse(Object.values(one.steps).map((s) => s.sentAt!).sort().at(-1)!);
      expect(one.progress).toMatchObject({ nextStep: step, eligible: false });
      expect(Date.parse(one.progress.dueAt!)).toBe(previousSentAt + days * DAY);

      travel(Date.parse(one.progress.dueAt!) - Date.now() + 60_000);
      const campaign = await sendStep(accountA, step, [{ listId: miami, row: 1 }]);
      expect(campaign).toMatchObject({ sent: 1, step });
      [one] = await fileRows(accountA, miami);
      expect(one.steps[step].status).toBe('sent');
    }
    const [one] = await fileRows(accountA, miami);
    expect(one.progress).toMatchObject({ state: 'completed', nextStep: null, eligible: false });
    await post(
      '/campaigns/step',
      { accountId: accountA, step: 'followup_5', leads: [{ listId: miami, row: 1 }], ...content('again') },
      400,
    );
    expect(outbox.filter((m) => m.to === 'one@miami.com' && m.subject.startsWith('followup_5'))).toHaveLength(1);
  });

  it('keeps leads at different stages and the state survives a restart', async () => {
    const before = await get(`/outreach/${accountA}`);
    await app.close();
    await closeDatabase();
    await startApp();
    const after = await get(`/outreach/${accountA}`);
    expect(after.steps).toEqual(before.steps);
    expect(after.overview).toEqual(before.overview);

    const states = (await fileRows(accountA, miami)).map((row) => [row.email, row.progress.state, row.progress.nextStep]);
    expect(states).toEqual([
      ['one@miami.com', 'completed', null],
      ['two@miami.com', 'ready', 'followup_2'],
      ['three@miami.com', 'failed', 'initial'],
      ['not-an-email', 'skipped', 'initial'],
      ['shared@x.com', 'ready', 'followup_1'],
    ]);
    expect(after.overview).toMatchObject({ completed: 1, contacted: 3, currentStep: 'followup_5', status: 'in_progress' });
  });

  it('frees leads again when a campaign is cancelled before sending', async () => {
    const started = await post('/campaigns/step', {
      accountId: accountA,
      step: 'followup_1',
      leads: [{ listId: miami, row: 5 }],
      ...content('followup_1'),
    });
    expect((await fileRows(accountA, miami))[4].progress.state).toBe('sending');
    await post(`/campaigns/${started.id}/cancel`);
    expect((await fileRows(accountA, miami))[4].progress).toMatchObject({ state: 'ready', eligible: true });
  });

  it('does not resend an email whose send was interrupted', async () => {
    outbox.length = 0;
    const started = await post('/campaigns/step', {
      accountId: accountA,
      step: 'followup_1',
      leads: [{ listId: miami, row: 5 }],
      ...content('followup_1'),
    });
    // Simulate a run killed right after handing the email to the mail server.
    const db = new MongoClient(mongo.getUri());
    await db.connect();
    const now = new Date().toISOString();
    await db
      .db('outreach-e2e')
      .collection('lists')
      .updateOne(
        { _id: miami as never },
        { $set: { 'rows.4.steps.followup_1': { status: 'sending', campaignId: started.id, attemptedAt: now, sentAt: null, error: null } } },
      );
    await db.db('outreach-e2e').collection('campaigns').updateOne({ _id: started.id as never }, { $set: { inFlight: 0 } });
    await db.close();
    // A write from outside the app reaches it through the change stream.
    await vi.waitFor(async () => expect((await fileRows(accountA, miami))[4].steps.followup_1?.status).toBe('sending'));

    const campaign = await runToEnd(started.id);
    expect(campaign).toMatchObject({ sent: 0, failed: 1 });
    expect(outbox).toEqual([]);
    const shared = (await fileRows(accountA, miami))[4];
    expect(shared.steps.followup_1.status).toBe('failed');
    expect(shared.progress).toMatchObject({ state: 'failed', nextStep: 'followup_1', eligible: true });
  });

  it('still sends range campaigns from the Campaigns page, which start the timeline too', async () => {
    outbox.length = 0;
    const started = await post('/campaigns', { accountId: accountA, listId: dallas, fromRow: 1, toRow: 3, skipAlreadySent: true, ...content('range') });
    expect(started).toMatchObject({ step: 'initial', fromRow: 1, toRow: 3, toSend: 2 });
    const campaign = await runToEnd(started.id);
    // shared@x.com is a different row in this file, but was already emailed from Miami by the same sender.
    expect(campaign).toMatchObject({ status: 'completed', sent: 2, skipped: 1 });
    expect(outbox.map((m) => m.to)).toEqual(['four@dallas.com', 'five@dallas.com']);
    const rows = await fileRows(accountA, dallas);
    expect(rows[0].progress).toMatchObject({ state: 'waiting', nextStep: 'followup_1' });
  });
});

describe('emails saved in the database', () => {
  const email = (subject: string, extra: object = {}) => ({ subject, body: `${subject} body`, attachmentChoice: 'none', attachmentId: null, ...extra });
  const steps = (prefix: string) =>
    Object.fromEntries(['initial', 'followup_1', 'followup_2', 'followup_3', 'followup_4', 'followup_5'].map((step) => [step, email(`${prefix} ${step}`)]));
  let accountId: string;

  it("saves a sender's initial email and follow-ups", async () => {
    accountId = (await post('/accounts', { provider: 'custom', fromName: 'Templates', email: 'templates@company.com', password: 'x', host: 'smtp.test', port: 465 })).id;
    expect(await get(`/templates/accounts/${accountId}`)).toEqual({ exists: false, template: null });

    const res = await request(app.getHttpServer())
      .put(`/api/templates/accounts/${accountId}`)
      .set('Authorization', await token())
      .send({ steps: steps('v1'), delaySeconds: 45 });
    expect(res.status).toBe(200);
    const loaded = await get(`/templates/accounts/${accountId}`);
    expect(loaded.exists).toBe(true);
    expect(loaded.template.delaySeconds).toBe(45);
    expect(loaded.template.steps.followup_3).toEqual({ subject: 'v1 followup_3', body: 'v1 followup_3 body', attachmentChoice: 'none', attachment: null });
  });

  it('keeps the saved delay when a save leaves it out, and looks up attachments', async () => {
    const db = new MongoClient(mongo.getUri());
    await db.connect();
    await db.db('outreach-e2e').collection('attachments').insertOne({
      _id: 'att-1' as never,
      id: 'att-1',
      kind: 'video',
      originalName: 'intro.mp4',
      mimeType: 'video/mp4',
      size: 1234,
      uploadedAt: new Date().toISOString(),
      url: 'https://blob.test/intro.mp4',
    });
    await db.close();

    const next = { ...steps('v2'), initial: email('v2 initial', { attachmentChoice: 'video', attachmentId: 'att-1' }), followup_1: email('v2 followup_1', { attachmentChoice: 'document', attachmentId: 'gone' }) };
    const res = await request(app.getHttpServer()).put(`/api/templates/accounts/${accountId}`).set('Authorization', await token()).send({ steps: next });
    expect(res.status).toBe(200);
    const { template } = await get(`/templates/accounts/${accountId}`);
    expect(template.delaySeconds).toBe(45);
    expect(template.steps.initial).toMatchObject({ subject: 'v2 initial', attachmentChoice: 'video', attachment: { id: 'att-1', originalName: 'intro.mp4' } });
    // A deleted attachment comes back as null, so the page asks for a new one.
    expect(template.steps.followup_1).toMatchObject({ attachmentChoice: 'document', attachment: null });
  });

  it('rejects invalid emails and unknown senders', async () => {
    const put = async (path: string, body: object) =>
      (await request(app.getHttpServer()).put(`/api/templates/${path}`).set('Authorization', await token()).send(body)).status;
    expect(await put(`accounts/${accountId}`, { steps: { ...steps('x'), initial: email('x'.repeat(251)) } })).toBe(400);
    expect(await put(`accounts/${accountId}`, { steps: { initial: email('only one') } })).toBe(400);
    expect(await put(`accounts/${accountId}`, { steps: steps('x'), delaySeconds: 2 })).toBe(400);
    expect(await put('accounts/no-such-sender', { steps: steps('x') })).toBe(404);
  });

  it('saves the Campaigns page email', async () => {
    expect(await get('/templates/campaigns')).toEqual({ exists: false, template: null });
    const res = await request(app.getHttpServer())
      .put('/api/templates/campaigns')
      .set('Authorization', await token())
      .send({ ...email('Campaign subject'), delaySeconds: 20, skipAlreadySent: false });
    expect(res.status).toBe(200);
    expect((await get('/templates/campaigns')).template).toMatchObject({ subject: 'Campaign subject', delaySeconds: 20, skipAlreadySent: false, attachment: null });
  });

  it('keeps saved emails after a restart', async () => {
    await app.close();
    await closeDatabase();
    await startApp();
    expect((await get(`/templates/accounts/${accountId}`)).template.steps.followup_5.subject).toBe('v2 followup_5');
    expect((await get('/templates/campaigns')).template.subject).toBe('Campaign subject');
  });
});

describe('sender accounts', () => {
  const sender = { provider: 'custom', fromName: 'John', email: 'john@company.com', password: 'hunter2 secret', host: 'smtp.test', port: 465 };
  const without = (field: keyof typeof sender) => Object.fromEntries(Object.entries(sender).filter(([key]) => key !== field));
  let accountId: string;

  async function rejected(body: object) {
    const res = await request(app.getHttpServer()).post('/api/accounts').set('Authorization', await token()).send(body);
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    return res.body.message as string[];
  }

  it('requires a name, an email and a password', async () => {
    expect(await rejected(without('fromName'))).toEqual(['Name is required.']);
    expect(await rejected({ ...sender, fromName: '   ' })).toEqual(['Name is required.']);
    expect(await rejected({ ...sender, fromName: 'x'.repeat(101) })).toEqual(['Name must be 100 characters or fewer.']);
    expect(await rejected(without('email'))).toEqual(['Email is required.']);
    expect(await rejected({ ...sender, email: '  ' })).toEqual(['Email is required.']);
    expect(await rejected({ ...sender, email: 'john@' })).toEqual(['Enter a valid email address.']);
    expect(await rejected(without('password'))).toEqual(['Password is required.']);
    expect(await rejected({ ...sender, password: '   ' })).toEqual(['Password is required.']);
    // Each missing field is reported once.
    expect(await rejected({ provider: 'custom', host: 'smtp.test' })).toEqual(['Email is required.', 'Password is required.', 'Name is required.']);
    expect((await get('/accounts')).map((a: { email: string }) => a.email)).not.toContain('john@company.com');
  });

  it('saves the name with the account and keeps the password encrypted and out of responses', async () => {
    logins.length = 0;
    const saved = await post('/accounts', { ...sender, fromName: '  John  ', email: ' John@Company.com ' });
    accountId = saved.id;
    expect(saved).toMatchObject({ fromName: 'John', email: 'john@company.com' });
    expect(saved).not.toHaveProperty('password');
    expect(saved).not.toHaveProperty('passwordEnc');
    // The login is checked with the mail server before anything is saved.
    expect(logins).toEqual([{ email: 'john@company.com', password: 'hunter2 secret' }]);

    const listed = (await get('/accounts')).find((a: { id: string }) => a.id === accountId);
    expect(listed).toMatchObject({ fromName: 'John', email: 'john@company.com' });
    const page = await get(`/outreach/${accountId}`);
    expect(page.account).toMatchObject({ fromName: 'John', email: 'john@company.com' });
    for (const body of [saved, listed, page, await get('/outreach')]) {
      expect(JSON.stringify(body)).not.toMatch(/hunter2|passwordEnc|"password"/);
    }

    const db = new MongoClient(mongo.getUri());
    await db.connect();
    const stored = await db.db('outreach-e2e').collection('accounts').findOne({ _id: accountId as never });
    await db.close();
    expect(stored).toMatchObject({ fromName: 'John', email: 'john@company.com', passwordEnc: expect.any(String) });
    expect(stored).not.toHaveProperty('password');
    expect(JSON.stringify(stored)).not.toContain('hunter2');
  });

  it('updates the name and password when the same email is added again', async () => {
    const again = await post('/accounts', { ...sender, fromName: 'John Smith', password: 'new secret' });
    expect(again).toMatchObject({ id: accountId, fromName: 'John Smith' });
    expect((await get('/accounts')).filter((a: { email: string }) => a.email === 'john@company.com')).toHaveLength(1);
  });

  it("sends through the existing mailer with the sender's name, email and password", async () => {
    logins.length = 0;
    fromHeaders.length = 0;
    await post('/campaigns/test', { accountId, to: 'me@test.com', subject: 'Hello', body: 'Testing', attachmentId: null });
    expect(logins).toEqual([{ email: 'john@company.com', password: 'new secret' }]);
    expect(fromHeaders).toEqual([{ name: 'John Smith', address: 'john@company.com' }]);
  });
});

describe('bulk send control center', () => {
  let john: string;
  let sarah: string;
  let johnLeads: string;
  let johnMore: string;
  let sarahLeads: string;
  const HOUR = 60 * 60 * 1000;

  const leads = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, i) => [`${prefix} Lead ${i + 1}`, 'Austin', 'TX', `${prefix.toLowerCase()}${i + 1}@leads.com`]);
  const target = (listId: string, step: string, fromRow: number, toRow: number, extra: object = {}) => ({ listId, step, fromRow, toRow, delaySeconds: 5, ...extra });
  const sender = async (accountId: string) => (await get('/bulk-send')).senders.find((s: { account: { id: string } }) => s.account.id === accountId);
  const lastSent = async (accountId: string, listId: string, step: string) =>
    (await sender(accountId)).files.find((f: { id: string }) => f.id === listId).lastSentRows[step];

  async function saveEmails(accountId: string, prefix: string) {
    const steps = Object.fromEntries(
      ['initial', 'followup_1', 'followup_2', 'followup_3', 'followup_4', 'followup_5'].map((step) => [
        step,
        { subject: `${prefix} ${step} for {{business_name}}`, body: `Hi {{business_name}}, ${prefix} ${step}.`, attachmentChoice: 'none', attachmentId: null },
      ]),
    );
    const res = await request(app.getHttpServer()).put(`/api/templates/accounts/${accountId}`).set('Authorization', await token()).send({ steps });
    expect(res.status).toBe(200);
  }

  async function refused(accountId: string, body: object, status = 400) {
    const res = await request(app.getHttpServer()).post(`/api/bulk-send/${accountId}/start`).set('Authorization', await token()).send(body);
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    return String(res.body.message);
  }

  it('lists every sender with its assigned leads, ready to send', async () => {
    john = (await post('/accounts', { provider: 'custom', fromName: 'John', email: 'john@bulk.com', password: 'x', host: 'smtp.test', port: 465 })).id;
    sarah = (await post('/accounts', { provider: 'custom', fromName: 'Sarah', email: 'sarah@bulk.com', password: 'x', host: 'smtp.test', port: 465 })).id;
    johnLeads = (await upload('John Leads.xlsx', leads('J', 6))).id;
    johnMore = (await upload('John More.xlsx', leads('JM', 2))).id;
    sarahLeads = (await upload('Sarah Leads.xlsx', leads('S', 3))).id;
    await post(`/contacts/${johnLeads}/sender`, { accountId: john });
    await post(`/contacts/${johnMore}/sender`, { accountId: john });
    await post(`/contacts/${sarahLeads}/sender`, { accountId: sarah });
    await saveEmails(john, 'John');
    await saveEmails(sarah, 'Sarah');

    const { senders } = await get('/bulk-send');
    expect(senders).toHaveLength((await get('/accounts')).length);
    const row = senders.find((s: { account: { id: string } }) => s.account.id === john);
    expect(row).toMatchObject({ assignedLeads: 8, status: 'ready', campaign: null, settings: null, busyWith: null });
    expect(row.account).not.toHaveProperty('passwordEnc');
    expect(row.files.map((f: { fileName: string; rows: number }) => [f.fileName, f.rows])).toEqual([
      ['John Leads.xlsx', 6],
      ['John More.xlsx', 2],
    ]);
    expect(row.files[0].lastSentRows).toEqual({ initial: 0, followup_1: 0, followup_2: 0, followup_3: 0, followup_4: 0, followup_5: 0 });
    expect((await sender(sarah)).assignedLeads).toBe(3);
  });

  it("previews a range with that sender's own saved email", async () => {
    const preview = await get(`/bulk-send/${john}/preview?listId=${johnLeads}&step=initial&fromRow=1&toRow=4`);
    expect(preview).toMatchObject({ total: 4, toSend: 4, skipped: [], contentError: null });
    expect(preview.content).toMatchObject({ subject: 'John initial for {{business_name}}', source: 'sender' });
    const sarahFollowup = await get(`/bulk-send/${sarah}/preview?listId=${sarahLeads}&step=followup_2&fromRow=1&toRow=3`);
    expect(sarahFollowup.content.subject).toBe('Sarah followup_2 for {{business_name}}');
    expect(sarahFollowup).toMatchObject({ toSend: 0, skipped: [{ reason: 'Initial email has not been sent yet', count: 3 }] });

    // Another sender's leads are never available.
    expect((await get(`/bulk-send/${john}/preview?listId=${sarahLeads}&step=initial&fromRow=1&toRow=3`, 400)).message).toMatch(/not assigned to john@bulk.com/);
    expect((await get(`/bulk-send/${john}/preview?listId=${johnLeads}&step=initial&fromRow=1&toRow=99`, 400)).message).toBe('John Leads.xlsx only has 6 rows.');
  });

  it('sends the initial email to a row range and saves the Last Sent Row', async () => {
    outbox.length = 0;
    const started = await post(`/bulk-send/${john}/start`, target(johnLeads, 'initial', 1, 3));
    expect(started).toMatchObject({ status: 'running', bulk: true, step: 'initial', fromRow: 1, toRow: 3, toSend: 3, delaySeconds: 5 });
    expect(await runToEnd(started.id)).toMatchObject({ status: 'completed', sent: 3, failed: 0 });
    expect(outbox.map((m) => m.to)).toEqual(['j1@leads.com', 'j2@leads.com', 'j3@leads.com']);
    expect(outbox[0].subject).toBe('John initial for J Lead 1');

    const row = await sender(john);
    expect(row.status).toBe('completed');
    expect(row.settings).toMatchObject({ listId: johnLeads, step: 'initial', fromRow: 1, toRow: 3, delaySeconds: 5, startAt: null });
    expect(await lastSent(john, johnLeads, 'initial')).toBe(3);
    const rows = await fileRows(john, johnLeads);
    expect(rows[0].steps.initial.status).toBe('sent');
    expect(rows[0].progress).toMatchObject({ state: 'waiting', nextStep: 'followup_1' });
  });

  it('keeps the Last Sent Row before a failed lead, and retries it without sending the others again', async () => {
    rejected.add('j5@leads.com');
    const started = await post(`/bulk-send/${john}/start`, target(johnLeads, 'initial', 4, 6));
    expect(await runToEnd(started.id)).toMatchObject({ status: 'completed', sent: 2, failed: 1 });
    // Row 6 was sent, but row 5 failed, so the next run has to start at row 5.
    expect(await lastSent(john, johnLeads, 'initial')).toBe(4);
    expect((await fileRows(john, johnLeads))[4].progress).toMatchObject({ state: 'failed', eligible: true });

    rejected.delete('j5@leads.com');
    outbox.length = 0;
    const retry = await post(`/bulk-send/${john}/start`, target(johnLeads, 'initial', 5, 6));
    expect(await runToEnd(retry.id)).toMatchObject({ status: 'completed', sent: 1, skipped: 1 });
    expect(outbox.map((m) => m.to)).toEqual(['j5@leads.com']);
    expect(await lastSent(john, johnLeads, 'initial')).toBe(6);
  });

  it("refuses another sender's leads, ranges with nothing to send, and bad settings", async () => {
    expect(await refused(john, target(sarahLeads, 'initial', 1, 3))).toMatch(/not assigned to john@bulk.com/);
    expect(await refused(john, target(johnLeads, 'initial', 1, 3))).toBe('None of rows 1–3 can get the initial email right now.');
    expect(await refused(sarah, target(sarahLeads, 'followup_1', 1, 3))).toBe('None of rows 1–3 can get the follow-up 1 right now.');
    expect(await refused(john, target(johnLeads, 'initial', 1, 3, { delaySeconds: 2 }))).toMatch(/delaySeconds/);
    expect(await refused(john, target(johnLeads, 'initial', 3, 1))).toBe('Start row must be 1 or more and not after the end row.');
    expect(await refused(john, target(johnLeads, 'initial', 1, 3, { startAt: new Date(Date.now() - HOUR).toISOString() }))).toBe(
      'That start time has passed. Pick a later time, or start now.',
    );
  });

  it("sends a follow-up with the sender's saved follow-up and starts the next wait from the actual send", async () => {
    expect(await refused(john, target(johnLeads, 'followup_1', 1, 6))).toMatch(/can get the follow-up 1 right now/);
    const early = await get(`/bulk-send/${john}/preview?listId=${johnLeads}&step=followup_1&fromRow=1&toRow=6`);
    expect(early).toMatchObject({ toSend: 0, skipped: [{ reason: 'Follow-up 1 not due yet', count: 6 }] });
    expect(early.nextDueAt).toBeTruthy();

    travel(2 * DAY + HOUR);
    outbox.length = 0;
    const started = await post(`/bulk-send/${john}/start`, target(johnLeads, 'followup_1', 1, 6));
    expect(await runToEnd(started.id)).toMatchObject({ status: 'completed', sent: 6 });
    expect(outbox.map((m) => m.subject)).toEqual([1, 2, 3, 4, 5, 6].map((n) => `John followup_1 for J Lead ${n}`));

    const rows = await fileRows(john, johnLeads);
    for (const row of rows) {
      expect(row.steps.followup_1.status).toBe('sent');
      expect(Date.parse(row.nextFollowupAt!)).toBe(Date.parse(row.steps.followup_1.sentAt!) + 3 * DAY);
      expect(row.progress).toMatchObject({ state: 'waiting', nextStep: 'followup_2', eligible: false });
    }
    expect(await lastSent(john, johnLeads, 'followup_1')).toBe(6);
    // Each step keeps its own Last Sent Row.
    expect(await lastSent(john, johnLeads, 'initial')).toBe(6);
  });

  it('starts a scheduled send only at its time, with the email saved by then', async () => {
    outbox.length = 0;
    const startAt = new Date(Date.now() + 2 * HOUR).toISOString();
    const scheduled = await post(`/bulk-send/${sarah}/start`, target(sarahLeads, 'initial', 1, 3, { startAt }));
    expect(scheduled).toMatchObject({ status: 'scheduled', startAt, toSend: 3 });
    expect((await sender(sarah)).status).toBe('scheduled');

    const early = await run(scheduled.id);
    expect(early.campaign.status).toBe('scheduled');
    // The runner sets one timer for the start time.
    expect(early.retryAfterMs).toBeGreaterThan(2 * HOUR - 60_000);
    expect(outbox).toEqual([]);

    await saveEmails(sarah, 'Sarah v2');
    travel(2 * HOUR + 1000);
    expect((await sender(sarah)).status).toBe('waiting');
    expect(await runToEnd(scheduled.id)).toMatchObject({ status: 'completed', sent: 3 });
    expect(outbox.map((m) => m.subject)).toEqual(['Sarah v2 initial for S Lead 1', 'Sarah v2 initial for S Lead 2', 'Sarah v2 initial for S Lead 3']);
    expect((await sender(sarah)).settings.startAt).toBe(startAt);
  });

  it('pauses before the next email and resumes from the next row without sending anything twice', async () => {
    outbox.length = 0;
    const started = await post(`/bulk-send/${john}/start`, target(johnMore, 'initial', 1, 2));
    // Pause is clicked while the run is sending, right after the first email goes out.
    afterSend.set('jm1@leads.com', () => post(`/campaigns/${started.id}/pause`));
    const first = await run(started.id);
    afterSend.clear();
    expect(first.campaign).toMatchObject({ status: 'paused', sent: 1 });

    travel(20 * 60_000);
    expect((await run(started.id)).campaign).toMatchObject({ status: 'paused', sent: 1 });
    expect(outbox.map((m) => m.to)).toEqual(['jm1@leads.com']);
    const paused = await sender(john);
    expect(paused.status).toBe('paused');
    expect(paused.campaign).toMatchObject({ processedThrough: 1, sent: 1 });
    expect(await lastSent(john, johnMore, 'initial')).toBe(1);
    // A paused (or scheduled) send is still the sender's bulk send in progress.
    expect(await refused(john, target(johnMore, 'initial', 2, 2), 409)).toMatch(/already has a bulk send in progress/);

    expect(await post(`/campaigns/${started.id}/resume`)).toMatchObject({ status: 'running' });
    expect(await runToEnd(started.id)).toMatchObject({ status: 'completed', sent: 2 });
    expect(outbox.map((m) => m.to)).toEqual(['jm1@leads.com', 'jm2@leads.com']);
    expect(await lastSent(john, johnMore, 'initial')).toBe(2);
  });

  it('waits while the sender is sending another campaign, then starts', async () => {
    const more = (await upload('Sarah More.xlsx', leads('SM', 2))).id;
    await post(`/contacts/${more}/sender`, { accountId: sarah });
    outbox.length = 0;
    const other = await post('/campaigns', { accountId: sarah, listId: more, fromRow: 1, toRow: 1, skipAlreadySent: true, ...content('range') });
    const bulk = await post(`/bulk-send/${sarah}/start`, target(more, 'initial', 2, 2));
    expect(bulk.status).toBe('scheduled');
    expect(await sender(sarah)).toMatchObject({ status: 'waiting', busyWith: 'Sarah More' });
    // It waits for Sarah's campaign to end rather than checking again and again.
    expect(await run(bulk.id)).toMatchObject({ campaign: { status: 'scheduled' }, retryAfterMs: null });

    expect(await runToEnd(other.id)).toMatchObject({ status: 'completed', sent: 1 });
    expect(await runToEnd(bulk.id)).toMatchObject({ status: 'completed', sent: 1 });
    expect(outbox.map((m) => m.to)).toEqual(['sm1@leads.com', 'sm2@leads.com']);
  });

  it('cancels a scheduled send', async () => {
    const startAt = new Date(Date.now() + 3 * DAY).toISOString();
    const scheduled = await post(`/bulk-send/${john}/start`, target(johnMore, 'followup_1', 1, 2, { startAt }));
    expect(scheduled).toMatchObject({ status: 'scheduled', toSend: 2 });
    expect(await post(`/campaigns/${scheduled.id}/cancel`)).toMatchObject({ status: 'cancelled' });
    expect((await sender(john)).status).toBe('ready');
    travel(3 * DAY + HOUR);
    expect((await run(scheduled.id)).campaign.status).toBe('cancelled');
  });

  it('moves the Last Sent Row when the sender sends a range from the Campaigns page', async () => {
    const own = (await upload('John Campaigns.xlsx', leads('JC', 4))).id;
    await post(`/contacts/${own}/sender`, { accountId: john });
    expect(await lastSent(john, own, 'initial')).toBe(0);

    outbox.length = 0;
    const started = await post('/campaigns', { accountId: john, listId: own, fromRow: 1, toRow: 3, skipAlreadySent: true, ...content('range') });
    expect(started.bulk).toBeUndefined();
    expect(await runToEnd(started.id)).toMatchObject({ status: 'completed', sent: 3 });
    expect(outbox.map((m) => m.to)).toEqual(['jc1@leads.com', 'jc2@leads.com', 'jc3@leads.com']);

    // Both pages send the same rows of the same file, so the next bulk send starts after them.
    expect(await lastSent(john, own, 'initial')).toBe(3);
    expect((await get(`/bulk-send/${john}/preview?listId=${own}&step=initial&fromRow=1&toRow=4`)).skipped).toEqual([
      { reason: 'Initial email was already sent', count: 3 },
    ]);
  });

  it('keeps settings, statuses and Last Sent Rows after a restart', async () => {
    await app.close();
    await closeDatabase();
    await startApp();
    const row = await sender(john);
    expect(row.files[0].lastSentRows).toMatchObject({ initial: 6, followup_1: 6 });
    expect(row.files[1].lastSentRows).toMatchObject({ initial: 2 });
    expect(row.settings).toMatchObject({ listId: johnMore, step: 'followup_1' });
    expect((await sender(sarah)).status).toBe('completed');
  });
});

describe('test emails', () => {
  // The same columns as an exported leads sheet: the business name is in a column called "name".
  const header = ['name', 'phone', 'city', 'email'];
  const body = 'Hi {{name}} ({{phone}}) in {{city}}. {{business_name}}, {{email}}.';
  let accountId: string;
  let secondFile: string;

  it("fills every column's placeholder from the sender's first lead file", async () => {
    accountId = (await post('/accounts', { provider: 'custom', fromName: 'Tester', email: 'tester@company.com', password: 'x', host: 'smtp.test', port: 465 })).id;
    // No lead file yet: the sample values are used and other columns are left as they are.
    outbox.length = 0;
    expect(await post('/campaigns/test', { accountId, to: 'me@test.com', subject: 'For {{name}}', body, attachmentId: null })).toMatchObject({ sample: null });
    expect(outbox[0]).toMatchObject({ to: 'me@test.com', subject: 'For {{name}}' });

    const first = (await upload('Leads Export.xlsx', [['Ifham', '555-0100', 'Karachi', 'ifham@leads.com']], header)).id;
    secondFile = (await upload('Second Export.xlsx', [['Bad Row', '', '', 'not-an-email'], ['Sara', '555-0200', 'Lahore', 'sara@leads.com']], header)).id;
    await post(`/contacts/${first}/sender`, { accountId });
    await post(`/contacts/${secondFile}/sender`, { accountId });

    outbox.length = 0;
    const res = await post('/campaigns/test', { accountId, to: 'me@test.com', subject: 'For {{name}}', body, attachmentId: null });
    expect(res.sample).toEqual({ fileName: 'Leads Export.xlsx', row: 1, name: 'Ifham' });
    // Filled in from the lead, but sent only to the test address.
    expect(outbox).toEqual([
      { to: 'me@test.com', subject: 'For Ifham', text: 'Hi Ifham (555-0100) in Karachi. Ifham, ifham@leads.com.' },
    ]);
  });

  it('uses the chosen lead file, skipping rows without a valid email', async () => {
    outbox.length = 0;
    const res = await post('/campaigns/test', { accountId, to: 'me@test.com', subject: 'For {{name}}', body, attachmentId: null, listId: secondFile });
    expect(res.sample).toEqual({ fileName: 'Second Export.xlsx', row: 2, name: 'Sara' });
    expect(outbox[0]).toMatchObject({ to: 'me@test.com', subject: 'For Sara', text: 'Hi Sara (555-0200) in Lahore. Sara, sara@leads.com.' });
  });

  it('uses each CSV row’s subject and multiline body for test and campaign messages', async () => {
    const csv = 'Agency_Name,Email,Subject,Email_Body,First_Name_Used,Video_Link\r\n' +
      'Atlas,one@atlas.test,"Hello, Atlas","Hi Sara,\r\n\r\nYour video",Sara,https://atlas.test/1\r\n' +
      'Bravo,two@bravo.test,Hello Bravo,Your demo,,https://bravo.test/2';
    const { body: file } = await request(app.getHttpServer())
      .post('/api/contacts/upload')
      .set('Authorization', await token())
      .attach('file', Buffer.from(csv), 'Agencies.CSV')
      .expect(201);
    expect(file).toMatchObject({ total: 2, valid: 2, headers: { businessName: 'Agency_Name', email: 'Email' } });
    await post(`/contacts/${file.id}/sender`, { accountId });
    const message = {
      accountId, listId: file.id, subject: '{{subject}}', attachmentId: null,
      body: '{{email_body}} for {{first_name_used|you}}\n{{video_link}}',
    };
    outbox.length = 0;
    await post('/campaigns/test', { ...message, to: 'me@test.com' });
    const started = await post('/campaigns', { ...message, fromRow: 1, toRow: 2, skipAlreadySent: true, delaySeconds: 5 });
    expect(await runToEnd(started.id)).toMatchObject({ status: 'completed', sent: 2 });
    const first = { subject: 'Hello, Atlas', text: 'Hi Sara,\n\nYour video for Sara\nhttps://atlas.test/1' };
    expect(outbox).toEqual([
      { to: 'me@test.com', ...first },
      { to: 'one@atlas.test', ...first },
      { to: 'two@bravo.test', subject: 'Hello Bravo', text: 'Your demo for you\nhttps://bravo.test/2' },
    ]);
  });

  it('fills {{name}} the same way in a real send', async () => {
    outbox.length = 0;
    const lists = await get('/contacts');
    const first = lists.find((list: { fileName: string }) => list.fileName === 'Leads Export.xlsx').id;
    const started = await post('/campaigns', { accountId, listId: first, fromRow: 1, toRow: 1, skipAlreadySent: true, subject: 'For {{name}}', body, attachmentId: null, delaySeconds: 5 });
    expect(await runToEnd(started.id)).toMatchObject({ status: 'completed', sent: 1 });
    expect(outbox).toEqual([
      { to: 'ifham@leads.com', subject: 'For Ifham', text: 'Hi Ifham (555-0100) in Karachi. Ifham, ifham@leads.com.' },
    ]);
  });
});

describe('two versions of the initial email', () => {
  const KEYS = ['initial', 'initial_2', 'followup_1', 'followup_2', 'followup_3', 'followup_4', 'followup_5'];
  const emails = (prefix: string, keys = KEYS) =>
    Object.fromEntries(keys.map((key) => [key, { subject: `${prefix} ${key} for {{business_name}}`, body: `${prefix} ${key}.`, attachmentChoice: 'none', attachmentId: null }]));
  const saveEmails = async (accountId: string, steps: object) => {
    const res = await request(app.getHttpServer()).put(`/api/templates/accounts/${accountId}`).set('Authorization', await token()).send({ steps });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  };
  let accountId: string;
  let listId: string;

  it('saves both versions, and keeps the second one when a save leaves it out', async () => {
    accountId = (await post('/accounts', { provider: 'custom', fromName: 'Dana', email: 'dana@company.com', password: 'x', host: 'smtp.test', port: 465 })).id;
    // Nothing saved yet: the second version starts empty.
    await saveEmails(accountId, emails('v1', KEYS.filter((key) => key !== 'initial_2')));
    expect((await get(`/templates/accounts/${accountId}`)).template.steps.initial_2).toMatchObject({ subject: '', body: '' });

    await saveEmails(accountId, emails('v2'));
    expect((await get(`/templates/accounts/${accountId}`)).template.steps).toMatchObject({
      initial: { subject: 'v2 initial for {{business_name}}' },
      initial_2: { subject: 'v2 initial_2 for {{business_name}}' },
    });
    // A page from before the second version existed saves without it; the saved one is kept.
    await saveEmails(accountId, emails('v3', KEYS.filter((key) => key !== 'initial_2')));
    expect((await get(`/templates/accounts/${accountId}`)).template.steps).toMatchObject({
      initial: { subject: 'v3 initial for {{business_name}}' },
      initial_2: { subject: 'v2 initial_2 for {{business_name}}' },
    });
  });

  it("sends the Tues, Wed, Fri version from the sender's page as the lead's initial email", async () => {
    listId = (await upload('Dana Leads.xlsx', [
      ['Dana One', 'Austin', 'TX', 'd1@leads.com'],
      ['Dana Two', 'Austin', 'TX', 'd2@leads.com'],
      ['Dana Three', 'Austin', 'TX', 'd3@leads.com'],
      ['Dana Four', 'Austin', 'TX', 'd4@leads.com'],
    ])).id;
    await post(`/contacts/${listId}/sender`, { accountId });

    outbox.length = 0;
    const started = await post('/campaigns/step', {
      accountId,
      step: 'initial',
      email: 'initial_2',
      leads: [{ listId, row: 1 }],
      subject: 'TWF for {{business_name}}',
      body: 'Tues, Wed, Fri version.',
      attachmentId: null,
      delaySeconds: 5,
    });
    expect(started).toMatchObject({ step: 'initial', email: 'initial_2', campaignName: 'Initial email Tues, Wed, Fri · dana@company.com' });
    expect(await runToEnd(started.id)).toMatchObject({ status: 'completed', sent: 1 });
    expect(outbox).toEqual([{ to: 'd1@leads.com', subject: 'TWF for Dana One', text: 'Tues, Wed, Fri version.' }]);
    // It counts as the initial email: the timeline started and follow-up 1 is next.
    expect((await fileRows(accountId, listId))[0].progress).toMatchObject({ state: 'waiting', nextStep: 'followup_1' });

    // So the other version never reaches that lead.
    const other = await request(app.getHttpServer())
      .post('/api/campaigns/step')
      .set('Authorization', await token())
      .send({ accountId, step: 'initial', leads: [{ listId, row: 1 }], subject: 'MTS', body: 'Mon, Thurs, Sat version.', attachmentId: null, delaySeconds: 5 });
    expect(other.status).toBe(400);
    // And a version is only ever sent as its own step.
    const mismatch = await request(app.getHttpServer())
      .post('/api/campaigns/step')
      .set('Authorization', await token())
      .send({ accountId, step: 'followup_1', email: 'initial_2', leads: [{ listId, row: 1 }], subject: 'x', body: 'x', attachmentId: null, delaySeconds: 5 });
    expect(mismatch.status).toBe(400);
  });

  it('bulk sends either version with its own saved email, sharing one Last Sent Row', async () => {
    const lastSent = async () =>
      (await get('/bulk-send')).senders.find((s: { account: { id: string } }) => s.account.id === accountId).files[0].lastSentRows.initial;
    const preview = await get(`/bulk-send/${accountId}/preview?listId=${listId}&step=initial_2&fromRow=1&toRow=2`);
    expect(preview).toMatchObject({ toSend: 1, skipped: [{ reason: 'Initial email was already sent', count: 1 }] });
    expect(preview.content.subject).toBe('v2 initial_2 for {{business_name}}');

    outbox.length = 0;
    const twf = await post(`/bulk-send/${accountId}/start`, { listId, step: 'initial_2', fromRow: 1, toRow: 2, delaySeconds: 5 });
    expect(twf).toMatchObject({ step: 'initial', email: 'initial_2', campaignName: 'Bulk send · Initial email Tues, Wed, Fri' });
    expect(await runToEnd(twf.id)).toMatchObject({ status: 'completed', sent: 1, skipped: 1 });
    expect(outbox.map((m) => [m.to, m.subject])).toEqual([['d2@leads.com', 'v2 initial_2 for Dana Two']]);
    expect(await lastSent()).toBe(2);

    // The other version carries on from the same Last Sent Row, with its own saved email.
    travel(1000);
    outbox.length = 0;
    const mts = await post(`/bulk-send/${accountId}/start`, { listId, step: 'initial', fromRow: 1, toRow: 4, delaySeconds: 5 });
    expect(await runToEnd(mts.id)).toMatchObject({ status: 'completed', sent: 2, skipped: 2 });
    expect(outbox.map((m) => [m.to, m.subject])).toEqual([
      ['d3@leads.com', 'v3 initial for Dana Three'],
      ['d4@leads.com', 'v3 initial for Dana Four'],
    ]);
    expect(await lastSent()).toBe(4);
    const row = (await get('/bulk-send')).senders.find((s: { account: { id: string } }) => s.account.id === accountId);
    expect(row.settings.step).toBe('initial');
  });
});

describe('import leads: search, status filter and deleting', () => {
  let accountId: string;
  let listId: string;
  const page = (query = '') => get(`/contacts/${listId}?pageSize=100${query}`);
  const rowsOf = (result: { rows: { row: number }[] }) => result.rows.map((r) => r.row);
  const rawList = async () => {
    const db = new MongoClient(mongo.getUri());
    await db.connect();
    const doc = await db.db('outreach-e2e').collection('lists').findOne({ _id: listId as never });
    const bulk = await db.db('outreach-e2e').collection('bulk_sends').findOne({ _id: accountId as never });
    await db.close();
    return { doc, bulk };
  };

  it('searches by name or email and filters by how far each lead has got', async () => {
    accountId = (await post('/accounts', { provider: 'custom', fromName: 'Evan', email: 'evan@company.com', password: 'x', host: 'smtp.test', port: 465 })).id;
    listId = (
      await upload('Evan Leads.xlsx', [
        ['Glow Salon', 'Miami', 'FL', 'hello@glow.com'],
        ['Luxe Hair', 'Miami', 'FL', 'info@luxe.com'],
        ['Bella Nails', 'Miami', 'FL', 'bella@nails.com'],
        ['Urban Cuts', 'Miami', 'FL', 'urban@cuts.com'],
        ['Coral Salon', 'Miami', 'FL', 'coral@spa.com'],
        ['Mane Street', 'Miami', 'FL', 'mane@street.com'],
      ])
    ).id;
    await post(`/contacts/${listId}/sender`, { accountId });
    const saved = Object.fromEntries(
      ['initial', 'followup_1', 'followup_2', 'followup_3', 'followup_4', 'followup_5'].map((key) => [
        key,
        { subject: `${key} for {{business_name}}`, body: `${key}.`, attachmentChoice: 'none', attachmentId: null },
      ]),
    );
    await request(app.getHttpServer()).put(`/api/templates/accounts/${accountId}`).set('Authorization', await token()).send({ steps: saved }).expect(200);
    await sendStep(accountId, 'initial', [1, 2, 3].map((row) => ({ listId, row })));
    travel(2 * DAY + 60_000);
    await sendStep(accountId, 'followup_1', [{ listId, row: 1 }]);

    const all = await page();
    expect(all).toMatchObject({ matching: 6, counts: { all: 6, not_sent: 3, sent: 2, followup_1: 1, followup_2: 0, followup_5: 0 } });
    expect(rowsOf(await page('&search=SALON'))).toEqual([1, 5]);
    expect(rowsOf(await page('&search=nails.com'))).toEqual([3]);
    // Counts follow the search, so each status option shows how many of the matches are at it.
    expect((await page('&search=salon')).counts).toMatchObject({ all: 2, not_sent: 1, followup_1: 1 });
    expect(rowsOf(await page('&status=not_sent'))).toEqual([4, 5, 6]);
    expect(rowsOf(await page('&status=sent'))).toEqual([2, 3]);
    expect(rowsOf(await page('&status=followup_1'))).toEqual([1]);
    expect(rowsOf(await page('&status=not_sent&search=coral'))).toEqual([5]);
    expect((await get(`/contacts/${listId}?status=bogus`, 400)).message).toMatch(/Status must be one of/);
  });

  it('deletes a wrong address after its initial email, so it gets no follow-ups', async () => {
    const updated = await request(app.getHttpServer()).delete(`/api/contacts/${listId}/rows/2`).set('Authorization', await token());
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({ total: 6, deleted: 1, sent: 2 });

    // Gone from the list, and every other lead keeps its row number.
    const after = await page();
    expect(rowsOf(after)).toEqual([1, 3, 4, 5, 6]);
    expect(after.rows.find((r: { row: number }) => r.row === 3)).toMatchObject({ businessName: 'Bella Nails', email: 'bella@nails.com' });
    expect(after.counts).toMatchObject({ all: 5, sent: 1 });
    // Erased from the database: only an empty numbered slot is left.
    const { doc } = await rawList();
    expect(doc!.rows[1]).toEqual({
      row: 2, businessName: '', location: '', email: '', valid: false, extraData: {}, status: 'pending',
      currentStage: null, nextFollowupAt: null, steps: {}, lastAttemptAt: null, error: null, deleted: true,
    });
    expect(JSON.stringify(doc)).not.toContain('info@luxe.com');

    // Follow-up 1 is due for row 3, but never for the deleted row 2.
    travel(2 * DAY);
    const eligible = (await get(`/outreach/${accountId}/eligible?step=followup_1`)).leads.map((l: { row: number }) => l.row);
    expect(eligible).toEqual([3]);
    outbox.length = 0;
    const bulk = await post(`/bulk-send/${accountId}/start`, { listId, step: 'followup_1', fromRow: 1, toRow: 3, delaySeconds: 5 });
    expect(await runToEnd(bulk.id)).toMatchObject({ status: 'completed', sent: 1, skipped: 2 });
    expect(outbox.map((m) => m.to)).toEqual(['bella@nails.com']);
    // A deleted row needs nothing, so the Last Sent Row moves past it.
    const sender = (await get('/bulk-send')).senders.find((s: { account: { id: string } }) => s.account.id === accountId);
    expect(sender.files[0].lastSentRows.followup_1).toBe(3);
    expect(sender.assignedLeads).toBe(5);
    expect((await get(`/outreach/${accountId}/files/${listId}`)).rows.map((r: { row: number }) => r.row)).toEqual([1, 3, 4, 5, 6]);

    const again = await request(app.getHttpServer()).delete(`/api/contacts/${listId}/rows/2`).set('Authorization', await token());
    expect(again.status).toBe(404);
  });

  it('skips a row deleted while a campaign is sending, and keeps it empty', async () => {
    outbox.length = 0;
    // A long pause between emails, so the first run stops after row 4.
    const started = await post('/campaigns', { accountId, listId, fromRow: 4, toRow: 6, skipAlreadySent: true, ...content('range'), delaySeconds: 600 });
    expect((await run(started.id)).campaign).toMatchObject({ status: 'running', sent: 1 });

    // Deleting the file is refused while a campaign is sending to it.
    const refused = await request(app.getHttpServer()).delete(`/api/contacts/${listId}`).set('Authorization', await token());
    expect(refused.status).toBe(409);
    expect(refused.body.message).toMatch(/is sending to this lead file/);

    await request(app.getHttpServer()).delete(`/api/contacts/${listId}/rows/5`).set('Authorization', await token()).expect(200);
    travel(15 * 60_000);
    expect(await runToEnd(started.id)).toMatchObject({ status: 'completed', sent: 2, skipped: 1 });
    expect(outbox.map((m) => m.to)).toEqual(['urban@cuts.com', 'mane@street.com']);
    const { doc } = await rawList();
    expect(doc!.rows[4]).toMatchObject({ row: 5, deleted: true, email: '', steps: {} });
  });

  it('deletes the whole file from the database', async () => {
    expect((await rawList()).bulk!.lastSentRows).toHaveProperty(`${listId}:followup_1`);
    await request(app.getHttpServer()).delete(`/api/contacts/${listId}`).set('Authorization', await token()).expect(200);
    await get(`/contacts/${listId}`, 404);
    const { doc, bulk } = await rawList();
    expect(doc).toBeNull();
    // Its Bulk Send Last Sent Rows and settings are cleared too.
    expect(bulk!.lastSentRows).not.toHaveProperty(`${listId}:followup_1`);
    expect(bulk!.listId).toBeNull();
    expect((await get('/contacts')).map((l: { id: string }) => l.id)).not.toContain(listId);
  });
});

describe('campaigns page: any email of the sequence to a row range', () => {
  let accountId: string;
  let listId: string;
  const range = (email: string | undefined, fromRow: number, toRow: number) => ({
    accountId,
    listId,
    fromRow,
    toRow,
    skipAlreadySent: true,
    subject: `${email ?? 'initial'} for {{business_name}}`,
    body: `${email ?? 'initial'} body.`,
    attachmentId: null,
    delaySeconds: 5,
    ...(email ? { email } : {}),
  });

  it('sends the Tues, Wed, Fri initial email to a range and records which version it was', async () => {
    accountId = (await post('/accounts', { provider: 'custom', fromName: 'Fay', email: 'fay@company.com', password: 'x', host: 'smtp.test', port: 465 })).id;
    listId = (
      await upload('Fay Leads.xlsx', [
        ['Fay One', 'Austin', 'TX', 'f1@leads.com'],
        ['Fay Two', 'Austin', 'TX', 'f2@leads.com'],
        ['Fay Three', 'Austin', 'TX', 'f3@leads.com'],
      ])
    ).id;
    await post(`/contacts/${listId}/sender`, { accountId });

    outbox.length = 0;
    const started = await post('/campaigns', range('initial_2', 1, 2));
    expect(started).toMatchObject({ step: 'initial', email: 'initial_2', fromRow: 1, toRow: 2, toSend: 2 });
    expect(await runToEnd(started.id)).toMatchObject({ status: 'completed', sent: 2 });
    expect(outbox.map((m) => [m.to, m.subject])).toEqual([
      ['f1@leads.com', 'initial_2 for Fay One'],
      ['f2@leads.com', 'initial_2 for Fay Two'],
    ]);
  });

  it('sends a follow-up only to leads in the range that are due for it', async () => {
    // Not due yet: 2 days haven't passed since the initial email.
    const early = await request(app.getHttpServer()).post('/api/campaigns').set('Authorization', await token()).send(range('followup_1', 1, 3));
    expect(early.status).toBe(400);
    expect(early.body.message).toBe('None of rows 1–3 can get the follow-up 1 right now.');

    travel(2 * DAY + 60_000);
    outbox.length = 0;
    const started = await post('/campaigns', range('followup_1', 1, 3));
    // Row 3 never got the initial email, so it is skipped.
    expect(started).toMatchObject({ step: 'followup_1', fromRow: 1, toRow: 3, total: 3, toSend: 2, skipAlreadySent: true });
    expect(started).not.toHaveProperty('email');
    expect(await runToEnd(started.id)).toMatchObject({ status: 'completed', sent: 2, skipped: 1 });
    expect(outbox.map((m) => [m.to, m.subject])).toEqual([
      ['f1@leads.com', 'followup_1 for Fay One'],
      ['f2@leads.com', 'followup_1 for Fay Two'],
    ]);
    // Timestamps and the next wait work as for any follow-up.
    const rows = await fileRows(accountId, listId);
    expect(rows[0].steps.followup_1.status).toBe('sent');
    expect(Date.parse(rows[0].nextFollowupAt!)).toBe(Date.parse(rows[0].steps.followup_1.sentAt!) + 3 * DAY);
    expect(rows[2].progress).toMatchObject({ state: 'not_started', nextStep: 'initial' });

    // Sending follow-up 1 again sends nothing twice.
    const again = await request(app.getHttpServer()).post('/api/campaigns').set('Authorization', await token()).send(range('followup_1', 1, 3));
    expect(again.status).toBe(400);
  });

  it('still sends the initial email when no email is given, as before', async () => {
    outbox.length = 0;
    const started = await post('/campaigns', range(undefined, 1, 3));
    expect(started).toMatchObject({ step: 'initial', toSend: 1 });
    expect(started).not.toHaveProperty('email');
    expect(await runToEnd(started.id)).toMatchObject({ status: 'completed', sent: 1, skipped: 2 });
    expect(outbox.map((m) => m.to)).toEqual(['f3@leads.com']);
  });
});

describe('bulk send notes', () => {
  let accountId: string;
  let listId: string;
  const put = (body: object) => request(app.getHttpServer()).put(`/api/bulk-send/${accountId}/notes`).set('Authorization', dummyToken).send(body);
  let dummyToken = '';
  const sender = async () => (await get('/bulk-send')).senders.find((s: { account: { id: string } }) => s.account.id === accountId);

  it('saves, edits and clears a sender’s notes without touching its settings', async () => {
    dummyToken = await token();
    accountId = (await post('/accounts', { provider: 'custom', fromName: 'Gia', email: 'gia@company.com', password: 'x', host: 'smtp.test', port: 465 })).id;
    expect(await sender()).toMatchObject({ notes: '', settings: null });

    const saved = await put({ notes: '  Warm leads only. Pause on Fridays.  ' });
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ notes: 'Warm leads only. Pause on Fridays.' });
    // Notes alone don't count as Bulk Send settings.
    expect(await sender()).toMatchObject({ notes: 'Warm leads only. Pause on Fridays.', settings: null, status: 'ready' });

    await put({ notes: 'Second version' }).expect(200);
    expect((await sender()).notes).toBe('Second version');

    expect((await put({ notes: 'x'.repeat(2001) })).body.message).toEqual(['Notes must be 2,000 characters or fewer.']);
    expect((await put({})).status).toBe(400);
    const unknown = await request(app.getHttpServer()).put('/api/bulk-send/no-such-sender/notes').set('Authorization', dummyToken).send({ notes: 'x' });
    expect(unknown.status).toBe(404);
    expect((await sender()).notes).toBe('Second version');
  });

  it('keeps the notes through a bulk send and a restart, and can clear them', async () => {
    listId = (await upload('Gia Leads.xlsx', [['Gia One', 'Austin', 'TX', 'g1@leads.com']])).id;
    await post(`/contacts/${listId}/sender`, { accountId });
    const steps = Object.fromEntries(
      ['initial', 'followup_1', 'followup_2', 'followup_3', 'followup_4', 'followup_5'].map((key) => [
        key,
        { subject: `${key} for {{business_name}}`, body: `${key}.`, attachmentChoice: 'none', attachmentId: null },
      ]),
    );
    await request(app.getHttpServer()).put(`/api/templates/accounts/${accountId}`).set('Authorization', dummyToken).send({ steps }).expect(200);
    const started = await post(`/bulk-send/${accountId}/start`, { listId, step: 'initial', fromRow: 1, toRow: 1, delaySeconds: 5 });
    expect(await runToEnd(started.id)).toMatchObject({ status: 'completed', sent: 1 });
    expect(await sender()).toMatchObject({ notes: 'Second version', settings: { listId, step: 'initial' } });
    expect((await sender()).files[0].lastSentRows.initial).toBe(1);

    await app.close();
    await closeDatabase();
    await startApp();
    dummyToken = await token();
    expect((await sender()).notes).toBe('Second version');

    await put({ notes: '' }).expect(200);
    expect(await sender()).toMatchObject({ notes: '', settings: { listId } });
    expect((await sender()).files[0].lastSentRows.initial).toBe(1);
  });
});

describe('leads page: every lead, with Replied and Outcome columns', () => {
  let hana: string;
  let ivy: string;
  let hanaFile: string;
  let ivyFile: string;
  const leads = (query = '') => get(`/leads?pageSize=500${query}`);
  const call = async (listId: string, row: number, what: 'replied' | 'outcome', body: object, status = 201) => {
    const res = await request(app.getHttpServer()).post(`/api/leads/${listId}/${row}/${what}`).set('Authorization', await token()).send(body);
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    return res.body;
  };
  const setReplied = (listId: string, row: number, replied: boolean, status = 201) => call(listId, row, 'replied', { replied }, status);
  const setOutcome = (listId: string, row: number, outcome: string | null, status = 201) => call(listId, row, 'outcome', { outcome }, status);
  const mine = (result: { rows: { listId: string; row: number }[] }) =>
    result.rows.filter((r) => r.listId === hanaFile || r.listId === ivyFile).map((r) => `${r.listId === hanaFile ? 'H' : 'I'}${r.row}`);
  const lead = async (listId: string, row: number) =>
    (await leads(`&listId=${listId}`)).rows.find((r: { row: number }) => r.row === row);
  const eligible = async (step: string) => (await get(`/outreach/${hana}/eligible?step=${step}`)).leads.map((l: { row: number }) => l.row);

  it('lists the leads of every file with their file, sender and stage', async () => {
    hana = (await post('/accounts', { provider: 'custom', fromName: 'Hana', email: 'hana@company.com', password: 'x', host: 'smtp.test', port: 465 })).id;
    ivy = (await post('/accounts', { provider: 'custom', fromName: 'Ivy', email: 'ivy@company.com', password: 'x', host: 'smtp.test', port: 465 })).id;
    hanaFile = (await upload('Hana Leads.xlsx', [
      ['Hana Salon', 'Austin', 'TX', 'h1@leads.com'],
      ['Hana Spa', 'Austin', 'TX', 'h2@leads.com'],
      ['Hana Nails', 'Austin', 'TX', 'h3@leads.com'],
    ])).id;
    travel(1000);
    ivyFile = (await upload('Ivy Leads.xlsx', [
      ['Ivy Barbers', 'Dallas', 'TX', 'i1@leads.com'],
      ['Ivy Salon', 'Dallas', 'TX', 'i2@leads.com'],
    ])).id;
    await post(`/contacts/${hanaFile}/sender`, { accountId: hana });
    await post(`/contacts/${ivyFile}/sender`, { accountId: ivy });
    await sendStep(hana, 'initial', [{ listId: hanaFile, row: 1 }, { listId: hanaFile, row: 2 }]);
    await request(app.getHttpServer()).delete(`/api/contacts/${ivyFile}/rows/1`).set('Authorization', await token()).expect(200);

    const all = await leads();
    // Newest file first, deleted rows left out.
    expect(mine(all)).toEqual(['I2', 'H1', 'H2', 'H3']);
    expect(await lead(hanaFile, 1)).toMatchObject({
      fileName: 'Hana Leads.xlsx',
      senderId: hana,
      businessName: 'Hana Salon',
      email: 'h1@leads.com',
      stage: 'sent',
      replied: false,
      outcome: null,
    });
    expect((await lead(hanaFile, 1)).lastSentAt).toBeTruthy();
  });

  it('searches by name or email and filters by file, sender and stage', async () => {
    expect(mine(await leads('&search=salon'))).toEqual(['I2', 'H1']);
    expect(mine(await leads('&search=h3@'))).toEqual(['H3']);
    expect(mine(await leads(`&listId=${hanaFile}`))).toEqual(['H1', 'H2', 'H3']);
    expect(mine(await leads(`&senderId=${ivy}`))).toEqual(['I2']);
    expect(mine(await leads(`&senderId=${hana}&stage=not_sent`))).toEqual(['H3']);
    expect((await get('/leads?outcome=bogus', 400)).message).toBeTruthy();
    expect((await get('/leads?replied=maybe', 400)).message).toBeTruthy();
  });

  it('marks a lead replied, which stops its follow-ups, and clears it again', async () => {
    expect(await setReplied(hanaFile, 1, true)).toEqual({ replied: true, status: 'replied' });
    expect(await lead(hanaFile, 1)).toMatchObject({ replied: true, outcome: null });
    expect(mine(await leads(`&listId=${hanaFile}&replied=yes`))).toEqual(['H1']);
    expect((await leads(`&listId=${hanaFile}`)).repliedCounts).toEqual({ yes: 1, no: 2 });

    travel(2 * DAY + 60_000);
    expect(await eligible('followup_1')).toEqual([2]);
    expect(await setReplied(hanaFile, 1, false)).toEqual({ replied: false, status: 'sent' });
    expect(await eligible('followup_1')).toEqual([1, 2]);
  });

  it('a conversation marks the lead replied too', async () => {
    expect(await setOutcome(hanaFile, 2, 'conversation')).toEqual({ outcome: 'conversation', status: 'replied' });
    expect(await lead(hanaFile, 2)).toMatchObject({ replied: true, outcome: 'conversation' });
    expect(await eligible('followup_1')).toEqual([1]);
    // Clearing the outcome leaves the lead replied; that is cleared in the Replied column.
    expect(await setOutcome(hanaFile, 2, null)).toEqual({ outcome: null, status: 'replied' });
    expect(await setReplied(hanaFile, 2, false)).toEqual({ replied: false, status: 'sent' });
  });

  it('won and lost take the lead out of the campaign: no initial email and no follow-ups', async () => {
    // Row 1 got the initial email; row 3 never did.
    expect(await setOutcome(hanaFile, 1, 'won')).toEqual({ outcome: 'won', status: 'sent' });
    expect(await setOutcome(hanaFile, 3, 'lost')).toEqual({ outcome: 'lost', status: 'pending' });
    expect(await eligible('followup_1')).toEqual([2]);
    expect(await eligible('initial')).toEqual([]);
    expect((await get(`/outreach/${hana}/files/${hanaFile}`)).rows.map((r: { progress: { label: string } }) => r.progress.label)).toEqual([
      'Won',
      'Follow-up 1 ready',
      'Lost',
    ]);

    outbox.length = 0;
    const range = await request(app.getHttpServer())
      .post('/api/campaigns')
      .set('Authorization', await token())
      .send({ accountId: hana, listId: hanaFile, fromRow: 3, toRow: 3, skipAlreadySent: false, ...content('range') });
    expect(range.status).toBe(400);
    const stats = await get(`/contacts/${hanaFile}/range?from=1&to=3&skipAlreadySent=false`);
    expect(stats).toMatchObject({ outOfCampaign: 2 });
    expect((await leads(`&listId=${hanaFile}`)).counts).toEqual({ all: 3, none: 1, conversation: 0, won: 1, lost: 1, not_interested: 0, out_of_campaign: 0 });

    // Not interested takes the lead out in the same way.
    expect(await setOutcome(hanaFile, 2, 'not_interested')).toEqual({ outcome: 'not_interested', status: 'sent' });
    expect(await eligible('followup_1')).toEqual([]);
    expect(await get(`/contacts/${hanaFile}/range?from=1&to=3&skipAlreadySent=false`)).toMatchObject({ outOfCampaign: 3 });
    expect((await leads(`&listId=${hanaFile}`)).counts).toMatchObject({ not_interested: 1, none: 0 });
    expect(await setOutcome(hanaFile, 2, null)).toEqual({ outcome: null, status: 'sent' });

    // Cleared, they are back in the campaign.
    expect(await setOutcome(hanaFile, 1, null)).toEqual({ outcome: null, status: 'sent' });
    expect(await setOutcome(hanaFile, 3, null)).toEqual({ outcome: null, status: 'pending' });
    expect(await eligible('followup_1')).toEqual([1, 2]);
    expect(await eligible('initial')).toEqual([3]);
  });

  it('shows leads marked replied elsewhere, keeps unsubscribed leads unsubscribed, and rejects bad values', async () => {
    await post(`/contacts/${hanaFile}/rows/2/status`, { status: 'replied' });
    expect(await lead(hanaFile, 2)).toMatchObject({ replied: true, outcome: null });

    await post(`/contacts/${ivyFile}/rows/2/status`, { status: 'unsubscribed' });
    expect(await setReplied(ivyFile, 2, true)).toEqual({ replied: false, status: 'unsubscribed' });
    expect(await setOutcome(ivyFile, 2, 'conversation')).toEqual({ outcome: 'conversation', status: 'unsubscribed' });

    // A lead marked with the earlier single dropdown ("replied" as an outcome) shows it in the Replied column only.
    const db = new MongoClient(mongo.getUri());
    await db.connect();
    await db.db('outreach-e2e').collection('lists').updateOne({ _id: hanaFile as never }, { $set: { 'rows.2.outcome': 'replied', 'rows.2.status': 'replied' } });
    await db.close();
    // A write from outside the app reaches it through the change stream.
    await vi.waitFor(async () => expect(await lead(hanaFile, 3)).toMatchObject({ replied: true, outcome: null }));

    expect((await setOutcome(hanaFile, 1, 'replied', 400)).message).toEqual([
      'Outcome must be one of: conversation, won, lost, not_interested, out_of_campaign.',
    ]);
    expect((await call(hanaFile, 1, 'replied', { replied: 'yes' }, 400)).message).toEqual(['Replied must be true or false.']);
    await setOutcome(ivyFile, 1, 'won', 404);
    await setReplied(ivyFile, 1, true, 404);
  });
});

describe('leads page: out from campaign', () => {
  let accountId: string;
  let listId: string;
  const setOutcome = async (row: number, outcome: string | null) => {
    const res = await request(app.getHttpServer()).post(`/api/leads/${listId}/${row}/outcome`).set('Authorization', await token()).send({ outcome });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body;
  };
  const saveEmails = async () => {
    const steps = Object.fromEntries(
      ['initial', 'followup_1', 'followup_2', 'followup_3', 'followup_4', 'followup_5'].map((key) => [
        key,
        { subject: `${key} for {{business_name}}`, body: `${key}.`, attachmentChoice: 'none', attachmentId: null },
      ]),
    );
    await request(app.getHttpServer()).put(`/api/templates/accounts/${accountId}`).set('Authorization', await token()).send({ steps }).expect(200);
  };

  it('gets no initial email from any page, even with "skip already emailed" off', async () => {
    accountId = (await post('/accounts', { provider: 'custom', fromName: 'Jade', email: 'jade@company.com', password: 'x', host: 'smtp.test', port: 465 })).id;
    listId = (await upload('Jade Leads.xlsx', [
      ['Jade One', 'Austin', 'TX', 'j1@out.com'],
      ['Jade Two', 'Austin', 'TX', 'j2@out.com'],
      ['Jade Three', 'Austin', 'TX', 'j3@out.com'],
    ])).id;
    await post(`/contacts/${listId}/sender`, { accountId });
    await saveEmails();

    // Out from campaign keeps the lead's status: it didn't reply.
    expect(await setOutcome(2, 'out_of_campaign')).toEqual({ outcome: 'out_of_campaign', status: 'pending' });
    const stats = await get(`/contacts/${listId}/range?from=1&to=3&skipAlreadySent=false`);
    expect(stats).toMatchObject({ total: 3, toSend: 2, outOfCampaign: 1 });

    outbox.length = 0;
    const range = await post('/campaigns', { accountId, listId, fromRow: 1, toRow: 3, skipAlreadySent: false, ...content('range') });
    expect(await runToEnd(range.id)).toMatchObject({ status: 'completed', sent: 2, skipped: 1 });
    expect(outbox.map((m) => m.to)).toEqual(['j1@out.com', 'j3@out.com']);

    // Not offered on the sender's page either, and it counts as done for the Last Sent Row.
    expect((await get(`/outreach/${accountId}/files/${listId}`)).rows[1].progress).toMatchObject({ state: 'skipped', label: 'Out from campaign', eligible: false });
  });

  it('gets no follow-ups from the sender page, Bulk Send or the Campaigns page', async () => {
    // Row 1 got the initial email, then is taken out of the campaign.
    await setOutcome(1, 'out_of_campaign');
    travel(2 * DAY + 60_000);
    expect((await get(`/outreach/${accountId}/eligible?step=followup_1`)).leads.map((l: { row: number }) => l.row)).toEqual([3]);

    const preview = await get(`/bulk-send/${accountId}/preview?listId=${listId}&step=followup_1&fromRow=1&toRow=3`);
    expect(preview).toMatchObject({ toSend: 1 });
    // Rows 1 and 2 are both out from campaign.
    expect(preview.skipped).toContainEqual({ reason: 'Out from campaign', count: 2 });

    // Even if it was picked before being taken out, the last check before sending stops it.
    outbox.length = 0;
    const picked = await post('/campaigns/step', { accountId, step: 'followup_1', leads: [{ listId, row: 3 }], ...content('followup_1') });
    await setOutcome(3, 'lost');
    expect(await runToEnd(picked.id)).toMatchObject({ status: 'completed', sent: 0, skipped: 1 });
    expect(outbox).toEqual([]);
    const refused = await request(app.getHttpServer()).post('/api/campaigns').set('Authorization', await token()).send({ accountId, listId, fromRow: 1, toRow: 3, skipAlreadySent: true, email: 'followup_1', ...content('followup_1') });
    expect(refused.status).toBe(400);

    const leads = await get(`/leads?listId=${listId}`);
    expect(leads.counts).toMatchObject({ all: 3, out_of_campaign: 2, lost: 1, none: 0 });
  });

  it('comes back into the campaign when the outcome is cleared', async () => {
    expect(await setOutcome(1, null)).toEqual({ outcome: null, status: 'sent' });
    expect((await get(`/outreach/${accountId}/eligible?step=followup_1`)).leads.map((l: { row: number }) => l.row)).toEqual([1]);
    outbox.length = 0;
    const started = await post('/campaigns/step', { accountId, step: 'followup_1', leads: [{ listId, row: 1 }], ...content('followup_1') });
    expect(await runToEnd(started.id)).toMatchObject({ status: 'completed', sent: 1 });
    expect(outbox.map((m) => m.to)).toEqual(['j1@out.com']);
  });
});

describe('dashboard stats', () => {
  it('counts replies, outcomes, each email of the sequence and emails per day', async () => {
    const stats = (tzOffset = 0) => get(`/leads/stats?days=30&tzOffset=${tzOffset}`);
    const before = await stats();
    expect(before.daily).toHaveLength(30);

    const accountId = (await post('/accounts', { provider: 'custom', fromName: 'Kai', email: 'kai@company.com', password: 'x', host: 'smtp.test', port: 465 })).id;
    const listId = (await upload('Kai Leads.xlsx', [
      ['Kai One', 'Austin', 'TX', 'k1@stats.com'],
      ['Kai Two', 'Austin', 'TX', 'k2@stats.com'],
      ['Kai Three', 'Austin', 'TX', 'k3@stats.com'],
      ['Kai Four', 'Austin', 'TX', 'k4@stats.com'],
    ])).id;
    await post(`/contacts/${listId}/sender`, { accountId });
    await sendStep(accountId, 'initial', [1, 2, 3].map((row) => ({ listId, row })));
    travel(2 * DAY + 60_000);
    await sendStep(accountId, 'followup_1', [{ listId, row: 1 }, { listId, row: 2 }]);
    const set = (row: number, what: string, body: object) =>
      request(app.getHttpServer()).post(`/api/leads/${listId}/${row}/${what}`).set('Authorization', dummy).send(body).expect(201);
    const dummy = await token();
    await set(1, 'replied', { replied: true });
    await set(2, 'outcome', { outcome: 'won' });
    await set(3, 'outcome', { outcome: 'lost' });
    // A deleted lead is not counted.
    await request(app.getHttpServer()).delete(`/api/contacts/${listId}/rows/4`).set('Authorization', dummy).expect(200);

    const after = await stats();
    const delta = (key: string) => after.totals[key] - before.totals[key];
    expect(['leads', 'emailed', 'replied', 'won', 'lost', 'conversation'].map((key) => [key, delta(key)])).toEqual([
      ['leads', 3],
      ['emailed', 3],
      ['replied', 1],
      ['won', 1],
      ['lost', 1],
      ['conversation', 0],
    ]);
    const sent = (s: { steps: { step: string; sent: number }[] }, step: string) => s.steps.find((x) => x.step === step)!.sent;
    expect(sent(after, 'initial') - sent(before, 'initial')).toBe(3);
    expect(sent(after, 'followup_1') - sent(before, 'followup_1')).toBe(2);
    expect(sent(after, 'followup_2') - sent(before, 'followup_2')).toBe(0);

    // The follow-ups went out today and the initial emails two days ago (a delete doesn't change past sends' days).
    const today = after.daily.at(-1);
    const twoDaysAgo = after.daily.at(-3);
    expect(today.date).toBe(new Date(Date.now()).toISOString().slice(0, 10));
    expect(today.followups - (before.daily.at(-1).date === today.date ? before.daily.at(-1).followups : 0)).toBe(2);
    expect(twoDaysAgo.initial).toBeGreaterThanOrEqual(3);

    // Days follow the browser's time zone (UTC+9 here).
    const tokyo = await stats(-540);
    expect(tokyo.daily.at(-1).date).toBe(new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10));
    expect((await get('/leads/stats?days=500', 400)).message).toBeTruthy();
  });
});

describe('analytics page', () => {
  it('breaks the numbers down per file and sender, after reply, and by the email replied to', async () => {
    const analytics = () => get(`/leads/analytics?days=30&tzOffset=0`);
    const before = await analytics();

    const accountId = (await post('/accounts', { provider: 'custom', fromName: 'Lia', email: 'lia@company.com', password: 'x', host: 'smtp.test', port: 465 })).id;
    const listId = (await upload('Lia Leads.xlsx', [
      ['Lia One', 'Austin', 'TX', 'l1@analytics.com'],
      ['Lia Two', 'Austin', 'TX', 'l2@analytics.com'],
      ['Lia Three', 'Austin', 'TX', 'l3@analytics.com'],
      ['Lia Four', 'Austin', 'TX', 'l4@analytics.com'],
      ['Lia Five', 'Austin', 'TX', 'l5@analytics.com'],
      ['Lia Six', 'Austin', 'TX', 'not-an-email'],
    ])).id;
    await post(`/contacts/${listId}/sender`, { accountId });
    rejected.add('l5@analytics.com');
    await sendStep(accountId, 'initial', [1, 2, 3, 4, 5].map((row) => ({ listId, row })));
    rejected.delete('l5@analytics.com');
    travel(2 * DAY + 60_000);
    await sendStep(accountId, 'followup_1', [1, 2, 3].map((row) => ({ listId, row })));

    const auth = await token();
    const set = (row: number, what: string, body: object) =>
      request(app.getHttpServer()).post(`/api/leads/${listId}/${row}/${what}`).set('Authorization', auth).send(body).expect(201);
    for (const row of [1, 3, 4]) await set(row, 'replied', { replied: true });
    await set(1, 'outcome', { outcome: 'won' });
    await set(2, 'outcome', { outcome: 'conversation' }); // also marks it replied
    await set(3, 'outcome', { outcome: 'lost' });
    await set(5, 'outcome', { outcome: 'lost' }); // never replied

    const after = await analytics();
    const expected = {
      leads: 6,
      emailed: 4,
      replied: 4,
      conversation: 1,
      won: 1,
      lost: 2,
      notInterested: 0,
      outOfCampaign: 0,
      unsubscribed: 0,
      invalid: 1,
      emailsSent: 7,
      followupsSent: 3,
      failed: 1,
    };
    expect(after.byFile.find((f: { listId: string }) => f.listId === listId)).toEqual({
      listId,
      fileName: 'Lia Leads.xlsx',
      senderId: accountId,
      uploadedAt: expect.any(String),
      ...expected,
    });
    expect(after.bySender.find((s: { senderId: string }) => s.senderId === accountId)).toEqual({ senderId: accountId, files: 1, ...expected });

    const delta = (key: string) => after.afterReply[key] - before.afterReply[key];
    expect(
      ['replied', 'won', 'conversation', 'lost', 'notInterested', 'outOfCampaign', 'noOutcome', 'outcomeWithoutReply'].map((key) => [key, delta(key)]),
    ).toEqual([
      ['replied', 4],
      ['won', 1],
      ['conversation', 1],
      ['lost', 1],
      ['notInterested', 0],
      ['outOfCampaign', 0],
      ['noOutcome', 1],
      ['outcomeWithoutReply', 1],
    ]);
    // Every reply is counted once, under the last email the lead had been sent.
    const replies = (a: { repliesByLastStep: { step: string; replied: number }[] }, step: string) => a.repliesByLastStep.find((r) => r.step === step)!.replied;
    expect(replies(after, 'followup_1') - replies(before, 'followup_1')).toBe(3);
    expect(replies(after, 'initial') - replies(before, 'initial')).toBe(1);
    expect(after.repliesByLastStep.reduce((sum: number, r: { replied: number }) => sum + r.replied, 0)).toBe(after.afterReply.replied);
    const step = (a: { steps: { step: string; sent: number; failed: number }[] }, name: string) => a.steps.find((s) => s.step === name)!;
    expect(step(after, 'initial').sent - step(before, 'initial').sent).toBe(4);
    expect(step(after, 'initial').failed - step(before, 'initial').failed).toBe(1);
    expect(after.daily).toHaveLength(30);

    // The dashboard's numbers agree with the analytics totals.
    const stats = await get('/leads/stats?days=30&tzOffset=0');
    for (const key of ['leads', 'emailed', 'replied', 'conversation', 'won', 'lost', 'outOfCampaign', 'unsubscribed']) {
      expect([key, stats.totals[key]]).toEqual([key, after.totals[key]]);
    }
  });
});
