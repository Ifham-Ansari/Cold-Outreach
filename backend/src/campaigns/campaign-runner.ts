import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { setTimeout as sleep } from 'node:timers/promises';
import { ensureIndexes } from '../common/database.js';
import { seconds } from '../common/logging.js';
import { CampaignEvents } from './campaign-events.js';
import { CampaignsService } from './campaigns.service.js';

/** setTimeout can't wait longer than about 24.8 days; a longer wait is set again when it fires. */
const MAX_TIMER_MS = 2 ** 31 - 1;
/** After an unexpected error (e.g. the database was unreachable), the campaign is tried again this much later. */
const ERROR_RETRY_MS = 30_000;
/** On shutdown, how long to wait for emails being handed to the mail server right now. */
const SHUTDOWN_WAIT_MS = 30_000;

/**
 * Sends every campaign from the server, so no browser tab has to stay open.
 * Each sender's campaign runs on its own, so senders send in parallel.
 *
 * A campaign is sent in runs (CampaignsService.run). Nothing is checked over and
 * over: between runs, and until a scheduled send's start time, it waits on one
 * timer; a bulk send waiting for its sender starts when that sender's campaign
 * ends ('released'); new and resumed campaigns start right away ('ready').
 */
@Injectable()
export class CampaignRunner implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Runner');
  /** The run loop of each campaign being sent right now. */
  private readonly loops = new Map<string, Promise<void>>();
  /** Campaigns asked to start while their loop was ending; started again once it has. */
  private readonly again = new Set<string>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly shutdown = new AbortController();

  constructor(
    private readonly campaigns: CampaignsService,
    private readonly events: CampaignEvents,
  ) {}

  onApplicationBootstrap() {
    this.events.on('ready', (id) => this.drive(id));
    this.events.on('released', (accountId) => void this.startWaiting(accountId));
    // Not awaited, so the API starts listening straight away.
    void this.pickUpUnfinished();
  }

  async onApplicationShutdown() {
    this.shutdown.abort();
    this.timers.forEach((timer) => clearTimeout(timer));
    this.timers.clear();
    if (!this.loops.size) return;
    // Each run stops before its next email and frees its campaign, so the next start carries on at once.
    this.logger.log(`Shutting down: stopping ${this.loops.size} campaign(s); they carry on when the server starts again`);
    await Promise.race([Promise.allSettled(this.loops.values()), sleep(SHUTDOWN_WAIT_MS)]);
  }

  /** Sends the campaign until it finishes or has to wait, unless it is already being sent. */
  drive(id: string) {
    if (this.shutdown.signal.aborted) return;
    if (this.loops.has(id)) {
      this.again.add(id);
      return;
    }
    this.clearTimer(id);
    const loop = this.runUntilWaiting(id)
      .catch((err: unknown) => {
        this.logger.error(`Campaign ${id}: ${(err as Error).message}. Trying again in ${seconds(ERROR_RETRY_MS)}`);
        this.later(id, ERROR_RETRY_MS);
      })
      .finally(() => {
        this.loops.delete(id);
        if (this.again.delete(id)) this.drive(id);
      });
    this.loops.set(id, loop);
  }

  private async runUntilWaiting(id: string) {
    while (!this.shutdown.signal.aborted) {
      const { campaign, retryAfterMs } = await this.campaigns.run(id, this.shutdown.signal);
      if (campaign.status !== 'running' && campaign.status !== 'scheduled') return;
      // A scheduled send whose sender is busy: 'released' starts it.
      if (retryAfterMs === null) return;
      if (retryAfterMs > 0) return this.later(id, retryAfterMs);
    }
  }

  /** Starts the sender's bulk sends that are due and were waiting for it to be free. */
  private async startWaiting(accountId: string) {
    try {
      (await this.campaigns.waitingIds(accountId)).forEach((id) => this.drive(id));
    } catch (err) {
      this.logger.error(`Could not check waiting bulk sends: ${(err as Error).message}`);
    }
  }

  private async pickUpUnfinished() {
    try {
      await ensureIndexes();
      const ids = await this.campaigns.unfinishedIds();
      if (ids.length) this.logger.log(`Picking up ${ids.length} running or scheduled campaign(s)`);
      ids.forEach((id) => this.drive(id));
    } catch (err) {
      this.logger.error(`Could not load running campaigns: ${(err as Error).message}. Trying again in ${seconds(ERROR_RETRY_MS)}`);
      if (!this.shutdown.signal.aborted) setTimeout(() => void this.pickUpUnfinished(), ERROR_RETRY_MS).unref();
    }
  }

  private later(id: string, ms: number) {
    if (this.shutdown.signal.aborted) return;
    this.clearTimer(id);
    this.timers.set(
      id,
      setTimeout(() => {
        this.timers.delete(id);
        this.drive(id);
      }, Math.min(ms, MAX_TIMER_MS)),
    );
  }

  private clearTimer(id: string) {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
  }
}
