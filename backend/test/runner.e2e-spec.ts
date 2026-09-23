import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import ExcelJS from 'exceljs';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { closeDatabase } from '../src/common/database.js';
import { MailerService, type SmtpCredentials } from '../src/common/mailer.service.js';

/*
 * The server sends campaigns on its own and pushes their progress over a real
 * WebSocket. Nothing here calls a run route or asks for progress: the test only
 * starts campaigns and listens to the socket. Real clock, real timers.
 */

interface CampaignEvent {
  id: string;
  accountId: string;
  status: string;
  sent: number;
  failed: number;
}

/** Each email is accepted after SEND_MS, so senders that send in parallel overlap. */
const SEND_MS = 400;
const sent: { from: string; to: string }[] = [];
const connections: { email: string; pool: boolean }[] = [];
let sending = 0;
let maxSending = 0;
const fakeMailer = {
  createTransport: ({ email }: SmtpCredentials, options?: { pool?: boolean }) => {
    connections.push({ email, pool: options?.pool ?? false });
    return {
      sendMail: async (message: { to: string }) => {
        maxSending = Math.max(maxSending, ++sending);
        await new Promise((resolve) => setTimeout(resolve, SEND_MS));
        sending--;
        sent.push({ from: email, to: message.to });
        return { messageId: `<${sent.length}@test>` };
      },
      close: () => undefined,
    };
  },
  verify: async () => undefined,
};

let mongo: MongoMemoryReplSet;
let app: INestApplication;
let url: string;
let token: string;
let socket: Socket;
const events: CampaignEvent[] = [];
const logs: { campaignId: string; entry: { result: string } }[] = [];

async function call(method: 'post' | 'put', path: string, body: object, status = method === 'post' ? 201 : 200) {
  const res = await request(app.getHttpServer())[method](`/api${path}`).set('Authorization', `Bearer ${token}`).send(body);
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body;
}

async function sender(name: string, leadCount: number) {
  const accountId = (await call('post', '/accounts', { provider: 'custom', fromName: name, email: `${name}@send.com`, password: 'x', host: 'smtp.test', port: 465 })).id;
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('Leads').addRows([
    ['Business Name', 'City', 'Email'],
    ...Array.from({ length: leadCount }, (_, i) => [`${name} Lead ${i + 1}`, 'Austin', `${name}${i + 1}@leads.com`]),
  ]);
  const upload = await request(app.getHttpServer())
    .post('/api/contacts/upload')
    .set('Authorization', `Bearer ${token}`)
    .attach('file', Buffer.from(await workbook.xlsx.writeBuffer()), `${name}.xlsx`);
  expect(upload.status).toBe(201);
  const listId = upload.body.id as string;
  await call('post', `/contacts/${listId}/sender`, { accountId });
  return { accountId, listId };
}

const email = { subject: 'Hello {{business_name}}', body: 'Hi {{business_name}}', attachmentId: null };

/** Resolves with the campaign's first pushed state that matches, including states already received. */
function pushed(id: string, match: (campaign: CampaignEvent) => boolean, timeoutMs = 20_000): Promise<CampaignEvent> {
  return new Promise((resolve, reject) => {
    const found = events.find((event) => event.id === id && match(event));
    if (found) return resolve(found);
    const timer = setTimeout(() => {
      socket.off('campaign', listener);
      reject(new Error(`No matching update for campaign ${id}. Last: ${JSON.stringify(events.filter((e) => e.id === id).at(-1))}`));
    }, timeoutMs);
    const listener = (event: CampaignEvent) => {
      if (event.id !== id || !match(event)) return;
      clearTimeout(timer);
      socket.off('campaign', listener);
      resolve(event);
    };
    socket.on('campaign', listener);
  });
}

function connect(auth: object): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const client = io(url, { transports: ['websocket'], auth, reconnection: false });
    client.once('connect', () => resolve(client));
    client.once('connect_error', (err) => {
      client.close();
      reject(err);
    });
  });
}

beforeAll(async () => {
  // A replica set, as on Atlas: lead files are kept in memory through the change stream.
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  Object.assign(process.env, {
    MONGODB_URI: mongo.getUri(),
    MONGODB_DB: 'runner-e2e',
    AUTH_USERNAME: 'tester',
    AUTH_PASSWORD: 'secret',
    AUTH_SECRET: 'e2e-auth-secret',
    ENCRYPTION_KEY: 'e2e-encryption-key',
  });
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(MailerService)
    .useValue(fakeMailer)
    .compile();
  app = moduleRef.createNestApplication();
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.listen(0);
  url = `http://localhost:${(app.getHttpServer().address() as AddressInfo).port}`;
  token = (await request(app.getHttpServer()).post('/api/auth/login').send({ username: 'tester', password: 'secret' })).body.token;
  socket = await connect({ token });
  socket.on('campaign', (event: CampaignEvent) => events.push(event));
  socket.on('campaign:log', (event: (typeof logs)[number]) => logs.push(event));
}, 180_000);

afterAll(async () => {
  socket?.close();
  await app?.close();
  await closeDatabase();
  await mongo?.stop();
});

describe('sending from the server, with progress over the socket', () => {
  it('refuses a socket without a valid sign-in token, and uses WebSocket only', async () => {
    await expect(connect({ token: 'not-a-token' })).rejects.toThrow('unauthorized');
    await expect(connect({})).rejects.toThrow('unauthorized');
    expect(socket.io.engine.transport.name).toBe('websocket');
  });

  it('sends from four senders in parallel, logging in once per sender', async () => {
    const senders = await Promise.all(['anna', 'ben', 'cara', 'dev'].map((name) => sender(name, 2)));
    const campaigns = await Promise.all(
      senders.map(({ accountId, listId }) =>
        call('post', '/campaigns', { accountId, listId, fromRow: 1, toRow: 2, skipAlreadySent: true, delaySeconds: 5, ...email }),
      ),
    );
    const done = await Promise.all(campaigns.map((campaign) => pushed(campaign.id, (c) => c.status === 'completed')));

    expect(done.map((c) => [c.sent, c.failed])).toEqual([[2, 0], [2, 0], [2, 0], [2, 0]]);
    expect(sent).toHaveLength(8);
    // All four senders were handing an email to their mail server at the same moment.
    expect(maxSending).toBe(4);
    // One pooled connection per sender, reused for its second email.
    expect(connections).toHaveLength(4);
    expect(connections.every((c) => c.pool)).toBe(true);
    for (const campaign of campaigns) {
      expect(logs.filter((log) => log.campaignId === campaign.id).map((log) => log.entry.result)).toEqual(['sent', 'sent']);
    }
  }, 30_000);

  it('starts a scheduled bulk send at its start time', async () => {
    const { accountId, listId } = await sender('erin', 1);
    await saveEmails(accountId);
    const startAt = new Date(Date.now() + 1500).toISOString();
    const scheduled = await call('post', `/bulk-send/${accountId}/start`, { listId, step: 'initial', fromRow: 1, toRow: 1, delaySeconds: 5, startAt });
    expect(scheduled.status).toBe('scheduled');

    await pushed(scheduled.id, (c) => c.status === 'completed');
    expect(Date.now()).toBeGreaterThanOrEqual(Date.parse(startAt));
    expect(sent.filter((s) => s.from === 'erin@send.com').map((s) => s.to)).toEqual(['erin1@leads.com']);
  }, 30_000);

  it('starts a bulk send waiting for its sender as soon as the sender is free', async () => {
    const { accountId, listId } = await sender('finn', 3);
    await saveEmails(accountId);
    // A long pause after row 1, so this campaign is still running when the bulk send is started.
    const first = await call('post', '/campaigns', { accountId, listId, fromRow: 1, toRow: 2, skipAlreadySent: true, delaySeconds: 600, ...email });
    await pushed(first.id, (c) => c.sent === 1);
    const bulk = await call('post', `/bulk-send/${accountId}/start`, { listId, step: 'initial', fromRow: 3, toRow: 3, delaySeconds: 5 });
    expect(bulk.status).toBe('scheduled');

    await call('post', `/campaigns/${first.id}/cancel`, {});
    await pushed(first.id, (c) => c.status === 'cancelled');
    await pushed(bulk.id, (c) => c.status === 'completed');
    expect(sent.filter((s) => s.from === 'finn@send.com').map((s) => s.to)).toEqual(['finn1@leads.com', 'finn3@leads.com']);
  }, 30_000);
});

async function saveEmails(accountId: string) {
  const steps = Object.fromEntries(
    ['initial', 'followup_1', 'followup_2', 'followup_3', 'followup_4', 'followup_5'].map((step) => [
      step,
      { subject: `${step} for {{business_name}}`, body: `Hi {{business_name}}, ${step}.`, attachmentChoice: 'none', attachmentId: null },
    ]),
  );
  await call('put', `/templates/accounts/${accountId}`, { steps });
}
