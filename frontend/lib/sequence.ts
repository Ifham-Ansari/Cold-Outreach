import { useCallback, useEffect, useState } from "react";
import type { Campaign, CampaignStep, EmailKey, LeadState, StepStatus } from "./api";

type Tone = "neutral" | "success" | "danger" | "warning" | "info";

export function stepLabel(step: CampaignStep): string {
  return step === "initial" ? "Initial email" : `Follow-up ${step.slice(-1)}`;
}

/** The step of the sequence an email is sent as: both versions of the initial email are the initial email. */
export function stepOfEmail(email: EmailKey): CampaignStep {
  return email === "initial_2" ? "initial" : email;
}

export function emailLabel(email: EmailKey): string {
  if (email === "initial") return "Initial email Mon, Thurs, Sat";
  if (email === "initial_2") return "Initial email Tues, Wed, Fri";
  return stepLabel(email);
}

/** A label in the middle of a sentence: "follow-up 1", "initial email Tues, Wed, Fri". */
export function inSentence(label: string): string {
  return label.charAt(0).toLowerCase() + label.slice(1);
}

/** The version of the initial email meant for the day of `ms`, in this browser's time zone; null on Sundays. */
export function initialEmailForDay(ms: number): EmailKey | null {
  const day = new Date(ms).getDay();
  if (day === 1 || day === 4 || day === 6) return "initial";
  if (day === 2 || day === 3 || day === 5) return "initial_2";
  return null;
}

/** "Rows 1–50 · leads.xlsx" for range campaigns, "Follow-up 1 · 20 leads · leads.xlsx" for picked leads. */
export function campaignScope(campaign: Pick<Campaign, "step" | "email" | "fromRow" | "toRow" | "listName" | "total">): string {
  const step = campaign.step ?? "initial";
  const label = campaign.email ? emailLabel(campaign.email) : stepLabel(step);
  if (campaign.fromRow != null && campaign.toRow != null) {
    return `${step === "initial" && !campaign.email ? "" : `${label} · `}Rows ${campaign.fromRow}–${campaign.toRow} · ${campaign.listName}`;
  }
  return `${label} · ${campaign.total} leads · ${campaign.listName}`;
}

export const STEP_STATUS: Record<StepStatus, { label: string; tone: Tone }> = {
  ready: { label: "READY", tone: "info" },
  sending: { label: "SENDING", tone: "info" },
  waiting: { label: "WAITING", tone: "warning" },
  sent: { label: "SENT", tone: "success" },
  completed: { label: "COMPLETED", tone: "success" },
  not_started: { label: "NOT STARTED", tone: "neutral" },
};

export const LEAD_STATE_TONE: Record<LeadState, Tone> = {
  not_started: "neutral",
  waiting: "warning",
  ready: "info",
  sending: "info",
  completed: "success",
  failed: "danger",
  skipped: "neutral",
  replied: "success",
  unsubscribed: "danger",
};

/**
 * The current time on the server's clock (eligibility is decided there),
 * ticking every second, for countdowns. Call `sync` with the `now` of each
 * API response.
 */
export function useServerNow(): [number, (serverNow: string) => void] {
  const [offset, setOffset] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const sync = useCallback((serverNow: string) => setOffset(Date.parse(serverNow) - Date.now()), []);
  return [now + offset, sync];
}
