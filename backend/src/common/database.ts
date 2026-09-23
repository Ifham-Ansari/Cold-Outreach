import { attachDatabasePool } from '@vercel/functions';
import { Logger } from '@nestjs/common';
import { type ClientSession, type Collection, MongoClient } from 'mongodb';

const logger = new Logger('MongoDB');

/** Documents use the app's own id as `_id`, so lookups by id hit the primary index. */
export type Doc<T> = T & { _id: string };

let client: MongoClient | null = null;

function mongo(): MongoClient {
  if (client) return client;
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set. Add your MongoDB Atlas connection string to the environment.');
  // The driver connects on the first query. attachDatabasePool lets Vercel close
  // idle connections before a function instance is suspended; it is a no-op elsewhere.
  client = new MongoClient(uri, { maxIdleTimeMS: 60_000 });
  attachDatabasePool(client);
  logger.log(`Connecting to database "${process.env.MONGODB_DB || 'cold-outreach'}"`);
  client.on('serverHeartbeatFailed', (event) => logger.warn(`Lost contact with ${event.connectionId}: ${event.failure.message}`));
  return client;
}

export function collection<T>(name: string): Collection<Doc<T>> {
  return mongo()
    .db(process.env.MONGODB_DB || 'cold-outreach')
    .collection<Doc<T>>(name);
}

/** A session, whose `operationTime` after a write says when the write happened (see CollectionMirror). */
export function startSession(): ClientSession {
  return mongo().startSession();
}

/**
 * Indexes for the queries run while sending (which campaigns a sender is running,
 * the newest bulk send per sender, a sender's lead files). Creating one that exists does nothing.
 */
export async function ensureIndexes(): Promise<void> {
  const campaigns = collection('campaigns');
  await Promise.all([
    campaigns.createIndex({ status: 1, accountId: 1 }),
    campaigns.createIndex({ accountId: 1, createdAt: -1 }),
    campaigns.createIndex({ createdAt: -1 }),
    campaigns.createIndex({ bulk: 1, createdAt: -1 }),
    collection('lists').createIndex({ assignedSenderId: 1, uploadedAt: 1 }),
  ]);
}

export async function pingDatabase(): Promise<void> {
  await mongo().db(process.env.MONGODB_DB || 'cold-outreach').command({ ping: 1 });
}

/** Closes the connection; the next query opens a new one. */
export async function closeDatabase(): Promise<void> {
  const current = client;
  client = null;
  await current?.close();
}

export function withoutMongoId<T>({ _id: _omit, ...rest }: Doc<T>): T {
  return rest as T;
}
