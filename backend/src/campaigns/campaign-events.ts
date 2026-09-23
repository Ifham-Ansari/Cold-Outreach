import { Injectable } from '@nestjs/common';
import { EventEmitter } from 'node:events';
import type { CampaignLogEntry, CampaignSummary } from './campaigns.service.js';

/** A campaign as it is pushed to the dashboard. */
export type CampaignUpdate = CampaignSummary;

interface Events {
  /** A campaign changed: status, counts, current row, next send time. */
  update: [CampaignUpdate];
  /** A campaign processed another lead. */
  log: [{ campaignId: string; entry: CampaignLogEntry }];
  /** A campaign has something to send, or may start: it was created or resumed. */
  ready: [campaignId: string];
  /** A sender stopped sending a campaign (finished or paused), so its waiting bulk send may start. */
  released: [accountId: string];
}

/** What happens to campaigns: the socket gateway pushes it to the dashboard, and the runner decides what to send next. */
@Injectable()
export class CampaignEvents extends EventEmitter<Events> {}
