import { api, ApiError, type Campaign } from "./api";

/*
 * Vercel stops a request after 5 minutes, so the backend sends a campaign in
 * runs of about 3 minutes. This keeps calling the next run until the campaign
 * finishes, for every running campaign, while the dashboard is open (on any
 * page). Scheduled bulk sends are checked the same way until they start. The
 * backend saves its place after every email and never lets two runs send the
 * same campaign, so retrying after an error is always safe.
 */

const driving = new Set<string>();
const listeners = new Set<(campaign: Campaign) => void>();
let active = false;

/** The dashboard turns this on while it is open; runs stop being started once it closes. */
export function setCampaignRunnerActive(value: boolean) {
  active = value;
}

/** Called with the campaign after every run. */
export function onCampaignUpdate(listener: (campaign: Campaign) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Starts sending a running (or scheduled) campaign, unless it is already being sent from this page. */
export function driveCampaign(id: string) {
  if (driving.has(id)) return;
  driving.add(id);
  void runUntilDone(id).finally(() => driving.delete(id));
}

async function runUntilDone(id: string) {
  while (active) {
    let waitMs = 5000;
    try {
      const { campaign, retryAfterMs } = await api.campaigns.run(id);
      listeners.forEach((listener) => listener(campaign));
      if (campaign.status !== "running" && campaign.status !== "scheduled") return;
      waitMs = retryAfterMs;
    } catch (err) {
      // Not found, signed out, etc. Timeouts, 5xx and network errors are retried.
      if (err instanceof ApiError && [400, 401, 403, 404].includes(err.status)) return;
    }
    if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
}
