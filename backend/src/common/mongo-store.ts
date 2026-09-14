import { MongoClient } from 'mongodb';

const COLLECTION = 'application_data';
let client: MongoClient | null = null;

async function collection() {
  const uri = process.env.MONGODB_URI;
  if (!uri) return null;

  client ??= new MongoClient(uri);
  await client.connect();
  return client.db(process.env.MONGODB_DB ?? 'cold-outreach').collection(COLLECTION);
}

export async function readStoredValue<T>(key: string): Promise<T | null> {
  const documents = await collection();
  if (!documents) return null;
  const document = await documents.findOne({ _id: key });
  return (document?.data as T | undefined) ?? null;
}

export async function writeStoredValue(key: string, data: unknown): Promise<boolean> {
  const documents = await collection();
  if (!documents) return false;
  await documents.updateOne(
    { _id: key },
    { $set: { data, updatedAt: new Date() } },
    { upsert: true },
  );
  return true;
}

export async function deleteStoredValue(key: string): Promise<boolean> {
  const documents = await collection();
  if (!documents) return false;
  await documents.deleteOne({ _id: key });
  return true;
}