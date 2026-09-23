import { Logger } from '@nestjs/common';
import type { ChangeStream, ChangeStreamDocument, ClientSession, Timestamp } from 'mongodb';
import { collection, type Doc, startSession } from './database.js';
import { seconds } from './logging.js';

/** How long a write waits for its change to come back before reading the document itself. */
const ECHO_TIMEOUT_MS = 5_000;
/** After the change stream fails (e.g. a long network outage), how long before loading everything again. */
const RESTART_DELAY_MS = 5_000;

const logger = new Logger('Mirror');

/**
 * A whole collection kept in memory, so reads cost nothing: it is loaded once,
 * then MongoDB's change stream sends each change as it happens, with only the
 * fields that changed. Every write, from this server or another one using the
 * same database, reaches it that way.
 *
 * Writes still go to the database, through `write()`, which waits until the
 * write's own change has come back, so the next read sees it.
 *
 * Without a replica set (a plain local mongod) there is no change stream; reads
 * then go to the database each time.
 */
export class CollectionMirror<T> {
  private docs = new Map<string, Doc<T>>();
  /** Cluster time of the latest change applied to each document. */
  private appliedAt = new Map<string, Timestamp>();
  private waiters = new Set<{ id: string; at: Timestamp; done: () => void }>();
  private ready: Promise<void> | null = null;
  private stream: ChangeStream<Doc<T>> | null = null;
  /** Bumped on every (re)load, so a stream that was replaced stops applying changes. */
  private generation = 0;
  private direct = false;
  private closed = false;

  /** `label` names the documents in the logs, e.g. "lead files". */
  constructor(
    private readonly name: string,
    private readonly label = name,
  ) {}

  private get db() {
    return collection<T>(this.name);
  }

  /** Every document. Shared with every other caller: never modify them. */
  async all(): Promise<Doc<T>[]> {
    await this.load();
    return this.direct ? ((await this.db.find().toArray()) as Doc<T>[]) : [...this.docs.values()];
  }

  /** One document. Shared with every other caller: never modify it. */
  async get(id: string): Promise<Doc<T> | undefined> {
    await this.load();
    if (this.direct) return ((await this.db.findOne({ _id: id } as never)) as Doc<T> | null) ?? undefined;
    return this.docs.get(id);
  }

  /**
   * Runs a write to document `id`, then waits until its change is applied here.
   * `changed` says from the result whether it changed anything: a write that
   * changes nothing sends no change to wait for.
   */
  async write<R>(id: string, run: (session: ClientSession) => Promise<R>, changed: (result: R) => boolean = () => true): Promise<R> {
    const session = startSession();
    try {
      const result = await run(session);
      if (changed(result) && session.operationTime) await this.caughtUp(id, session.operationTime);
      return result;
    } finally {
      await session.endSession();
    }
  }

  /** Loads the collection into memory now, instead of on the first read. */
  warm() {
    void this.load().catch(() => undefined);
  }

  async close() {
    this.closed = true;
    this.generation++;
    await this.stream?.close().catch(() => undefined);
  }

  private load(): Promise<void> {
    this.ready ??= this.start().catch((err: unknown) => {
      this.ready = null;
      logger.error(`Could not load ${this.label}: ${(err as Error).message}`);
      throw err;
    });
    return this.ready;
  }

  private async start() {
    const generation = ++this.generation;
    const startedAt = Date.now();
    const stream = this.db.watch<Doc<T>>();
    let first: ChangeStreamDocument<Doc<T>> | null;
    try {
      // Opens the stream on the server before the documents are read, so no change can slip in between.
      first = await stream.tryNext();
    } catch (err) {
      await stream.close().catch(() => undefined);
      if (!/replica set|\$changeStream/i.test((err as Error).message)) throw err;
      logger.warn(`MongoDB has no change streams here (not a replica set), so ${this.label} are read from the database each time`);
      this.direct = true;
      return;
    }
    const docs = (await this.db.find().toArray()) as Doc<T>[];
    if (generation !== this.generation) {
      await stream.close().catch(() => undefined);
      return;
    }
    this.docs = new Map(docs.map((doc) => [doc._id, doc]));
    this.appliedAt.clear();
    this.stream = stream;
    if (first) this.apply(first);
    void this.follow(stream, generation);
    logger.log(`${docs.length} ${this.label} loaded into memory in ${seconds(Date.now() - startedAt)}; changes arrive through the change stream`);
  }

  private async follow(stream: ChangeStream<Doc<T>>, generation: number) {
    try {
      // The driver resumes the stream by itself after brief network errors.
      for await (const event of stream) {
        if (generation !== this.generation) return;
        this.apply(event);
      }
    } catch (err) {
      if (generation !== this.generation || this.closed) return;
      logger.warn(`The change stream for ${this.label} stopped (${(err as Error).message}); loading them again in ${seconds(RESTART_DELAY_MS)}`);
      this.restart(RESTART_DELAY_MS);
    }
  }

  /** Throws the copy away and loads everything again, e.g. after the collection was dropped. */
  private restart(delayMs = 0) {
    this.generation++;
    this.ready = null;
    void this.stream?.close().catch(() => undefined);
    this.stream = null;
    setTimeout(() => !this.closed && this.warm(), delayMs).unref();
  }

  private apply(event: ChangeStreamDocument<Doc<T>>) {
    let id: string;
    switch (event.operationType) {
      case 'insert':
      case 'replace':
        id = event.documentKey._id;
        this.docs.set(id, event.fullDocument as Doc<T>);
        break;
      case 'update': {
        id = event.documentKey._id;
        const doc = this.docs.get(id);
        if (!doc) {
          void this.reloadOne(id);
          break;
        }
        const { updatedFields = {}, removedFields = [], truncatedArrays = [] } = event.updateDescription;
        for (const { field, newSize } of truncatedArrays) {
          const array = getPath(doc, field);
          if (Array.isArray(array)) array.length = newSize;
        }
        for (const [path, value] of Object.entries(updatedFields)) setPath(doc, path, value);
        for (const path of removedFields) unsetPath(doc, path);
        break;
      }
      case 'delete':
        id = event.documentKey._id;
        this.docs.delete(id);
        break;
      default:
        // The collection was dropped, renamed or the stream invalidated.
        this.restart();
        return;
    }
    if (event.clusterTime) this.appliedAt.set(id, event.clusterTime);
    for (const waiter of this.waiters) {
      const applied = this.appliedAt.get(waiter.id);
      if (applied && !isBefore(applied, waiter.at)) waiter.done();
    }
  }

  private async caughtUp(id: string, at: Timestamp) {
    await this.load();
    if (this.direct) return;
    const applied = this.appliedAt.get(id);
    if (applied && !isBefore(applied, at)) return;
    await new Promise<void>((resolve) => {
      const waiter = {
        id,
        at,
        done: () => {
          clearTimeout(timer);
          this.waiters.delete(waiter);
          resolve();
        },
      };
      // The change hasn't come back in time (e.g. the stream is reconnecting): read the document itself.
      const timer = setTimeout(() => {
        this.waiters.delete(waiter);
        logger.warn(`A change to ${this.label} ${id} took over ${seconds(ECHO_TIMEOUT_MS)} to arrive; reading it directly`);
        void this.reloadOne(id).finally(resolve);
      }, ECHO_TIMEOUT_MS);
      this.waiters.add(waiter);
    });
  }

  private async reloadOne(id: string) {
    const doc = (await this.db.findOne({ _id: id } as never).catch(() => null)) as Doc<T> | null;
    if (doc) this.docs.set(id, doc);
    else this.docs.delete(id);
  }
}

function isBefore(a: Timestamp, b: Timestamp) {
  return a.t < b.t || (a.t === b.t && a.i < b.i);
}

// Paths in change events are dotted, with array positions as numbers: `rows.4.steps.initial`.
function getPath(target: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], target);
}

function setPath(target: object, path: string, value: unknown) {
  const keys = path.split('.');
  let node = target as Record<string, unknown>;
  for (const key of keys.slice(0, -1)) {
    if (node[key] === null || typeof node[key] !== 'object') node[key] = {};
    node = node[key] as Record<string, unknown>;
  }
  node[keys.at(-1)!] = value;
}

function unsetPath(target: object, path: string) {
  const keys = path.split('.');
  const parent = keys.length === 1 ? target : getPath(target, keys.slice(0, -1).join('.'));
  if (parent && typeof parent === 'object') delete (parent as Record<string, unknown>)[keys.at(-1)!];
}
