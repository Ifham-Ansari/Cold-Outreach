import { attachDatabasePool } from '@vercel/functions';
import { type Collection, MongoClient } from 'mongodb';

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
  return client;
}

export function collection<T>(name: string): Collection<Doc<T>> {
  return mongo()
    .db(process.env.MONGODB_DB || 'cold-outreach')
    .collection<Doc<T>>(name);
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
