// Copies the old file-based data in backend/data into MongoDB.
// Run from backend/: pnpm migrate:mongodb
// Attachments are not copied: upload them again in the dashboard (they now live in Vercel Blob).
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MongoClient } from 'mongodb';

if (process.env.MONGODB_URI === undefined && existsSync('.env')) process.loadEnvFile('.env');
if (!process.env.MONGODB_URI) throw new Error('Set MONGODB_URI in backend/.env first.');

const dataDirectory = join(process.cwd(), 'data');
const client = new MongoClient(process.env.MONGODB_URI);
const db = client.db(process.env.MONGODB_DB || 'cold-outreach');

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
}

async function upsertAll(name, records) {
  for (const record of records) {
    await db.collection(name).replaceOne({ _id: record.id }, { _id: record.id, ...record }, { upsert: true });
  }
  console.log(`${name}: ${records.length} migrated`);
}

try {
  await upsertAll('accounts', await readJson(join(dataDirectory, 'accounts.json'), []));

  const listsDirectory = join(dataDirectory, 'lists');
  const listFiles = existsSync(listsDirectory) ? await readdir(listsDirectory) : [];
  const lists = [];
  for (const name of listFiles.filter((n) => n.endsWith('.json'))) {
    lists.push(await readJson(join(listsDirectory, name), null));
  }
  await upsertAll('lists', lists.filter(Boolean));

  const campaigns = await readJson(join(dataDirectory, 'campaigns.json'), []);
  await upsertAll(
    'campaigns',
    campaigns.map((campaign) => ({
      ...campaign,
      // Old campaigns cannot be resumed; start the same rows again instead.
      status: campaign.status === 'running' ? 'interrupted' : campaign.status,
      cancelRequested: false,
      queue: [],
      position: 0,
      consecutiveFailures: 0,
      leaseUntil: null,
    })),
  );
} finally {
  await client.close();
}
