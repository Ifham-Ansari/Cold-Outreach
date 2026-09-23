import { useEffect, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { accessToken, api, API_URL, signOut, type Campaign, type CampaignLogEntry, type CampaignSummary } from "./api";

/*
 * Live campaign progress, pushed by the backend over Socket.IO (WebSocket only,
 * never HTTP long-polling). The backend sends every campaign by itself, so the
 * dashboard only listens: nothing here asks the server again and again.
 */

/** A campaign as it is pushed: without its log, subject and body. */
export type CampaignUpdate = CampaignSummary;

const LOG_ENTRIES_KEPT = 200;

let socket: Socket | null = null;
const updateListeners = new Set<(campaign: CampaignUpdate) => void>();
const logListeners = new Set<(event: { campaignId: string; entry: CampaignLogEntry }) => void>();
const reconnectListeners = new Set<() => void>();

/** Opens the connection while the dashboard is shown; the returned function closes it. */
export function connectLive(): () => void {
  if (typeof window === "undefined" || socket) return () => undefined;
  const current = io(new URL(API_URL).origin, {
    transports: ["websocket"],
    // Read on every (re)connect, so a new sign-in is used.
    auth: (send) => send({ token: accessToken() }),
  });
  let connectedBefore = false;
  current.on("connect", () => {
    // Updates may have been missed while disconnected (e.g. the backend restarted).
    if (connectedBefore) reconnectListeners.forEach((listener) => listener());
    connectedBefore = true;
  });
  current.on("connect_error", (err) => {
    // The sign-in expired or the backend's AUTH_SECRET changed. Other errors reconnect by themselves.
    if (err.message === "unauthorized") signOut();
  });
  current.on("campaign", (campaign: CampaignUpdate) => updateListeners.forEach((listener) => listener(campaign)));
  current.on("campaign:log", (event: { campaignId: string; entry: CampaignLogEntry }) => logListeners.forEach((listener) => listener(event)));
  socket = current;
  return () => {
    current.close();
    if (socket === current) socket = null;
  };
}

function subscribe<T>(listeners: Set<T>, listener: T) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Called whenever any campaign changes: created, started, another lead processed, paused, finished. */
export const onCampaignUpdate = (listener: (campaign: CampaignUpdate) => void) => subscribe(updateListeners, listener);

/** Called with each lead a campaign processes. */
export const onCampaignLog = (listener: (event: { campaignId: string; entry: CampaignLogEntry }) => void) => subscribe(logListeners, listener);

/** Called when the connection comes back after being lost, when anything shown may be out of date. */
export const onReconnect = (listener: () => void) => subscribe(reconnectListeners, listener);

/** A campaign with its log, loaded once and then kept up to date from the socket. */
export function useLiveCampaign(id: string | null): Campaign | null {
  const [campaign, setCampaign] = useState<Campaign | null>(null);

  useEffect(() => {
    if (!id) return;
    let stopped = false;
    const load = () =>
      api.campaigns
        .get(id)
        .then((next) => !stopped && setCampaign(next))
        .catch(() => undefined);
    void load();
    const offUpdate = onCampaignUpdate((update) => {
      if (update.id === id) setCampaign((current) => (current?.id === id ? { ...current, ...update } : current));
    });
    const offLog = onCampaignLog(({ campaignId, entry }) => {
      if (campaignId !== id) return;
      setCampaign((current) => {
        if (current?.id !== id) return current;
        const log = current.log ?? [];
        // Already in the log if it was processed just before the campaign was loaded.
        if (log.slice(-5).some((e) => e.row === entry.row && e.at === entry.at && e.result === entry.result)) return current;
        return { ...current, log: [...log, entry].slice(-LOG_ENTRIES_KEPT) };
      });
    });
    const offReconnect = onReconnect(() => void load());
    return () => {
      stopped = true;
      offUpdate();
      offLog();
      offReconnect();
    };
  }, [id]);

  return campaign?.id === id ? campaign : null;
}
