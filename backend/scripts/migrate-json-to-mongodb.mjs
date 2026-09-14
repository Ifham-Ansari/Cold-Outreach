import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { MongoClient } from 'mongodb';

if (process.env.MONGODB_URI === undefined) process.loadEnvFile('.env');
if (!process.env.MONGODB_URI) throw new Error('Set MONGODB_URI in backend/.env first.');

const dataDirectory = join(process.cwd(), 'data');
const client = new MongoClient(process.env.MONGODB_URI);
const collection = client.db(process.env.MONGODB_DB ?? 'cold-outreach').collection('application_data');

async function migrate(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name);
    if (entry.isDirectory()) await migrate(file);
    else if (entry.name.endsWith('.json')) {
      const key = relative(dataDirectory, file).replaceAll('\\', '/');
      const data = JSON.parse(await readFile(file, 'utf8'));
      await collection.updateOne({ _id: key }, { $set: { data, updatedAt: new Date() } }, { upsert: true });
      console.log(`Migrated ${key}`);
    }
  }
}

try {
  await client.connect();
  await migrate(dataDirectory);
} finally {
  await client.close();
}