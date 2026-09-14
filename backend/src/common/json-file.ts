import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, relative } from 'node:path';
import { DATA_DIR } from './paths.js';
import { deleteStoredValue, readStoredValue, writeStoredValue } from './mongo-store.js';

const writeQueues = new Map<string, Promise<void>>();

export async function readJsonFile<T>(file: string, fallback: T): Promise<T> {
  const stored = await readStoredValue<T>(storageKey(file));
  if (stored !== null) return stored;

  if (process.env.MONGODB_URI) return fallback;
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
    throw err;
  }
}

/**
 * Serializes the data immediately, then writes it after any pending write to
 * the same file, so concurrent saves can never interleave or land out of order.
 */
export function writeJsonFile(file: string, data: unknown): Promise<void> {
  const previous = writeQueues.get(file) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(async () => {
      if (await writeStoredValue(storageKey(file), data)) return;
      const json = JSON.stringify(data);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, json, 'utf8');
    });
  writeQueues.set(file, next);
  return next;
}

export async function deleteJsonFile(file: string): Promise<void> {
  if (await deleteStoredValue(storageKey(file))) return;
  const { rm } = await import('node:fs/promises');
  await rm(file, { force: true });
}

function storageKey(file: string) {
  return relative(DATA_DIR, file).replaceAll('\\', '/');
}
