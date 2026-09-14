"use client";

import { useEffect, useRef, useState } from "react";
import { api, ApiError, errorText, type Account, type Campaign, type CampaignStatus, type ListSummary, type RangeStats } from "@/lib/api";
import type { Draft } from "@/lib/draft";
import { formatBytes, formatDateTime, formatDuration, formatNumber } from "@/lib/format";
import type { RowRange } from "@/lib/range";
import { Alert, Badge, Button, cx, Input, ProgressBar, Step, useNotifications } from "./ui";

const STATUS: Record<CampaignStatus, { label: string; tone: "info" | "success" | "neutral" | "danger" | "warning" }> = {
  running: { label: "Sending", tone: "info" },
  completed: { label: "Completed", tone: "success" },
  cancelled: { label: "Cancelled", tone: "neutral" },
  stopped: { label: "Stopped", tone: "danger" },
  interrupted: { label: "Interrupted", tone: "warning" },
};

export function SendPanel({
  account,
  list,
  range,
  rangeError,
  draft,
  onDraftChange,
  rowsVersion,
  onRowsChanged,
}: {
  account: Account | null;
  list: ListSummary | null;
  range: RowRange | null;
  rangeError: string | null;
  draft: Draft;
  onDraftChange: (patch: Partial<Draft>) => void;
  rowsVersion: number;
  onRowsChanged: () => void;
}) {
  const { confirm, toast } = useNotifications();
  const [stats, setStats] = useState<{ key: string; value: RangeStats | null; error: string | null } | null>(null);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [active, setActive] = useState<Campaign | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const lastAttempts = useRef(0);
  const driving = useRef(new Set<string>());
  const mounted = useRef(true);

  const statsKey = list && range ? `${list.id}:${range.from}:${range.to}:${draft.skipAlreadySent}:${rowsVersion}` : null;
  const currentStats = stats && stats.key === statsKey ? stats : null;

  useEffect(() => {
    if (!list || !range || !statsKey) return;
    const timer = setTimeout(() => {
      api.contacts
        .range(list.id, range.from, range.to, draft.skipAlreadySent)
        .then((value) => setStats({ key: statsKey, value, error: null }))
        .catch((err) => setStats({ key: statsKey, value: null, error: errorText(err) }));
    }, 250);
    return () => clearTimeout(timer);
    // statsKey captures every input of this request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statsKey]);

  useEffect(() => {
    api.campaigns
      .list()
      .then((list) => {
        setCampaigns(list);
        const running = list.find((c) => c.status === "running");
        if (running) setActiveId(running.id);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!activeId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      try {
        const campaign = await api.campaigns.get(activeId);
        if (stopped) return;
        setActive(campaign);
        setCampaigns((list) => list.map((c) => (c.id === campaign.id ? { ...campaign, log: undefined } : c)));
        const attempts = campaign.sent + campaign.failed;
        if (attempts !== lastAttempts.current) {
          lastAttempts.current = attempts;
          onRowsChanged();
        }
        if (campaign.status === "running") timer = setTimeout(poll, 2000);
      } catch {
        if (!stopped) timer = setTimeout(poll, 5000);
      }
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Every running campaign is sent from this page, a few minutes per request (see driveCampaign).
  const runningIds = campaigns
    .filter((c) => c.status === "running")
    .map((c) => c.id)
    .join(",");
  useEffect(() => {
    for (const id of runningIds ? runningIds.split(",") : []) {
      if (driving.current.has(id)) continue;
      driving.current.add(id);
      void driveCampaign(
        id,
        (campaign) => {
          setCampaigns((list) => list.map((c) => (c.id === campaign.id ? { ...campaign, log: undefined } : c)));
          if (campaign.status !== "running") {
            setActive((current) => (current?.id === campaign.id ? campaign : current));
            onRowsChanged();
          }
        },
        () => mounted.current,
      ).finally(() => driving.current.delete(id));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runningIds]);

  const attachment = draft.attachmentChoice === "none" ? null : draft.attachment;
  const busySender = account && campaigns.find((c) => c.status === "running" && c.accountId === account.id);
  const toSend = currentStats?.value?.toSend ?? null;

  const blocker = !account
    ? "Add a sender account in step 1."
    : !list
      ? "Upload a contact list in step 2."
      : !range
        ? (rangeError ?? "Choose the From and To rows in step 2.")
        : !draft.subject.trim()
          ? "Write a subject."
          : !draft.body.trim()
            ? "Write the email body."
            : draft.attachmentChoice !== "none" && !draft.attachment
              ? `Upload or pick the ${draft.attachmentChoice}, or set the attachment to “None”.`
              : !Number.isInteger(draft.delaySeconds) || draft.delaySeconds < 5 || draft.delaySeconds > 600
                ? "Delay must be between 5 and 600 seconds."
                : busySender
                  ? `${account.email} is already sending a campaign.`
                  : toSend === 0
                    ? "Nothing to send in this range — all rows are invalid, duplicates or already emailed."
                    : null;

  async function start() {
    if (blocker || !account || !list || !range) return;
    const count = toSend ?? range.to - range.from + 1;
    if (!(await confirm({
      title: `Send ${formatNumber(count)} emails?`,
      description: `Send from ${account.email} to rows ${range.from}–${range.to} of ${list.fileName}. Emails are sent about every ${draft.delaySeconds} seconds and can be cancelled at any time. Keep this page open until it finishes.`,
      confirmLabel: "Start sending",
      tone: "primary",
    }))) return;

    setStarting(true);
    setStartError(null);
    try {
      const campaign = await api.campaigns.start({
        accountId: account.id,
        listId: list.id,
        fromRow: range.from,
        toRow: range.to,
        subject: draft.subject,
        body: draft.body,
        attachmentId: attachment?.id ?? null,
        delaySeconds: draft.delaySeconds,
        skipAlreadySent: draft.skipAlreadySent,
      });
      lastAttempts.current = 0;
      setCampaigns((list) => [campaign, ...list]);
      setActive(campaign);
      setActiveId(campaign.id);
      toast("Campaign started.", "success");
    } catch (err) {
      setStartError(errorText(err));
    } finally {
      setStarting(false);
    }
  }

  async function cancel(campaign: Campaign) {
    if (!(await confirm({ title: "Stop campaign?", description: "Emails already sent cannot be unsent.", confirmLabel: "Stop campaign", tone: "danger" }))) return;
    try {
      setActive(await api.campaigns.cancel(campaign.id));
      toast("Campaign stopped.", "info");
    } catch (err) {
      setStartError(errorText(err));
    }
  }

  return (
    <Step number={4} title="Review & send" description="Emails go out one by one with a pause in between, so your mailbox isn’t flagged.">
      <div className="space-y-5">
        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
          <Summary label="From">{account ? account.email : <Missing />}</Summary>
          <Summary label="Recipients">
            {list && range ? (
              <>
                Rows {formatNumber(range.from)}–{formatNumber(range.to)} of {list.fileName}
              </>
            ) : (
              <Missing />
            )}
          </Summary>
          <Summary label="Will be emailed">
            {currentStats?.value ? (
              <span>
                <span className="font-semibold text-zinc-900">{formatNumber(currentStats.value.toSend)}</span>
                {currentStats.value.total !== currentStats.value.toSend && (
                  <span className="text-zinc-500">
                    {" "}
                    · skipping{" "}
                    {[
                      currentStats.value.invalid && `${currentStats.value.invalid} invalid`,
                      currentStats.value.alreadySent && `${currentStats.value.alreadySent} already emailed`,
                      currentStats.value.duplicates && `${currentStats.value.duplicates} duplicates`,
                    ]
                      .filter(Boolean)
                      .join(", ")}
                  </span>
                )}
              </span>
            ) : currentStats?.error ? (
              <span className="text-red-600">{currentStats.error}</span>
            ) : (
              <Missing />
            )}
          </Summary>
          <Summary label="Attachment">
            {attachment ? (
              <>
                {attachment.originalName} <span className="text-zinc-500">({formatBytes(attachment.size)})</span>
              </>
            ) : (
              <span className="text-zinc-500">None</span>
            )}
          </Summary>
          <Summary label="Subject">
            <span className="line-clamp-1">{draft.subject || <Missing />}</span>
          </Summary>
          <Summary label="Estimated time">
            {toSend ? `≈ ${formatDuration(toSend * draft.delaySeconds)} + upload time per email` : <Missing />}
          </Summary>
        </dl>

        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-lg bg-zinc-50 px-3 py-2.5 text-sm">
          <label className="flex items-center gap-2">
            <span className="text-zinc-700">Wait</span>
            <Input
              type="number"
              min={5}
              max={600}
              value={Number.isFinite(draft.delaySeconds) ? draft.delaySeconds : ""}
              onChange={(e) => onDraftChange({ delaySeconds: e.target.valueAsNumber })}
              className="w-20"
            />
            <span className="text-zinc-700">seconds between emails</span>
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={draft.skipAlreadySent}
              onChange={(e) => onDraftChange({ skipAlreadySent: e.target.checked })}
              className="size-4 accent-indigo-600"
            />
            <span className="text-zinc-700">Skip businesses already emailed from this list</span>
          </label>
        </div>

        {account?.provider === "gmail" && toSend !== null && toSend > 400 && (
          <Alert tone="warning">
            Gmail allows about 500 emails a day (2,000 on Google Workspace). Sending more gets the account blocked for 24 hours — split this into smaller ranges.
          </Alert>
        )}
        {toSend !== null && toSend > 100 && (
          <Alert tone="info">
            Large batches from a mailbox that doesn’t usually send much tend to land in spam. Consider starting with 30–50 a day and increasing gradually.
          </Alert>
        )}
        {startError && <Alert tone="danger">{startError}</Alert>}

        <div className="flex flex-wrap items-center gap-3">
          <Button variant="primary" onClick={start} busy={starting} disabled={Boolean(blocker)} className="px-5 py-2.5">
            {toSend ? `Send ${formatNumber(toSend)} emails` : "Send emails"}
          </Button>
          {blocker && <span className="text-sm text-zinc-500">{blocker}</span>}
        </div>

        {active && <CampaignProgress campaign={active} onCancel={() => cancel(active)} />}

        {campaigns.length > 0 && (
          <div>
            <h3 className="mb-2 text-sm font-medium text-zinc-700">Recent campaigns</h3>
            <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
              {campaigns.slice(0, 8).map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => setActiveId(c.id)}
                    className={cx(
                      "flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-left text-sm hover:bg-zinc-50",
                      c.id === activeId && "bg-indigo-50/50",
                    )}
                  >
                    <Badge tone={STATUS[c.status].tone}>{STATUS[c.status].label}</Badge>
                    <span className="text-zinc-800">
                      Rows {c.fromRow}–{c.toRow} · {c.listName}
                    </span>
                    <span className="text-zinc-500">{c.accountEmail}</span>
                    <span className="ml-auto text-xs text-zinc-500">
                      {c.sent} sent · {c.failed} failed · {formatDateTime(c.createdAt)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Step>
  );
}

function Summary({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs uppercase tracking-wide text-zinc-500">{label}</dt>
      <dd className="mt-0.5 truncate text-zinc-800">{children}</dd>
    </div>
  );
}

function Missing() {
  return <span className="text-zinc-400">—</span>;
}

function CampaignProgress({ campaign, onCancel }: { campaign: Campaign; onCancel: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  const running = campaign.status === "running";

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);

  const processed = campaign.sent + campaign.failed + campaign.skipped;
  const secondsToNext = campaign.nextSendAt ? Math.max(0, Math.ceil((Date.parse(campaign.nextSendAt) - now) / 1000)) : null;
  const log = [...(campaign.log ?? [])].reverse();

  return (
    <div className="space-y-3 rounded-lg border border-zinc-200 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <Badge tone={STATUS[campaign.status].tone}>{STATUS[campaign.status].label}</Badge>
        <span className="text-sm text-zinc-700">
          Rows {campaign.fromRow}–{campaign.toRow} · {campaign.listName} · from {campaign.accountEmail}
        </span>
        {running && !campaign.cancelRequested && (
          <Button size="sm" variant="danger" className="ml-auto" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>

      <ProgressBar value={campaign.total ? processed / campaign.total : 0} />

      <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
        <span className="text-emerald-700">
          <b className="tabular-nums">{campaign.sent}</b> sent
        </span>
        <span className="text-red-700">
          <b className="tabular-nums">{campaign.failed}</b> failed
        </span>
        <span className="text-zinc-500">
          <b className="tabular-nums">{campaign.skipped}</b> skipped
        </span>
        <span className="text-zinc-500">
          <b className="tabular-nums">{campaign.total - processed}</b> remaining
        </span>
        {running && (
          <span className="ml-auto text-indigo-700">
            {campaign.cancelRequested
              ? "Stopping…"
              : secondsToNext !== null
              ? `Next email in ${formatDuration(secondsToNext)}`
              : campaign.currentRow
                ? `Sending row ${campaign.currentRow}…`
                : "Starting…"}
          </span>
        )}
      </div>

      {running && (
        <Alert tone="info">
          Keep this page open while sending — it starts each batch of emails. If you close it, sending pauses and picks up where it left off when you open the page again.
        </Alert>
      )}

      {campaign.error && <Alert tone={campaign.status === "interrupted" ? "warning" : "danger"}>{campaign.error}</Alert>}

      {log.length > 0 && (
        <div className="max-h-72 overflow-auto rounded-md border border-zinc-100">
          <table className="w-full min-w-[560px] text-left text-xs">
            <thead className="sticky top-0 bg-zinc-50 text-zinc-500">
              <tr>
                <th className="px-2 py-1.5 font-medium">Row</th>
                <th className="px-2 py-1.5 font-medium">Business</th>
                <th className="px-2 py-1.5 font-medium">Email</th>
                <th className="px-2 py-1.5 font-medium">Result</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-50">
              {log.map((entry) => (
                <tr key={`${entry.row}-${entry.at}`}>
                  <td className="px-2 py-1.5 tabular-nums text-zinc-500">{entry.row}</td>
                  <td className="max-w-48 truncate px-2 py-1.5 text-zinc-800">{entry.businessName || "—"}</td>
                  <td className="max-w-56 truncate px-2 py-1.5 text-zinc-600">{entry.email || "—"}</td>
                  <td className="px-2 py-1.5">
                    <Badge
                      tone={entry.result === "sent" ? "success" : entry.result === "failed" ? "danger" : "neutral"}
                      title={entry.message ?? undefined}
                    >
                      {entry.result === "sent" ? "Sent" : entry.result === "failed" ? "Failed" : "Skipped"}
                    </Badge>
                    {entry.message && <span className="ml-2 text-zinc-500">{entry.message}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/**
 * Vercel stops a request after 5 minutes, so the backend sends a campaign in
 * runs of about 3 minutes. This keeps calling the next run until the campaign
 * finishes. The backend saves its place after every email and never lets two
 * runs send the same campaign, so retrying after an error is always safe.
 */
async function driveCampaign(id: string, onUpdate: (campaign: Campaign) => void, isActive: () => boolean) {
  while (isActive()) {
    let waitMs = 5000;
    try {
      const { campaign, retryAfterMs } = await api.campaigns.run(id);
      onUpdate(campaign);
      if (campaign.status !== "running") return;
      waitMs = retryAfterMs;
    } catch (err) {
      // Not found, signed out, etc. Timeouts, 5xx and network errors are retried.
      if (err instanceof ApiError && [400, 401, 403, 404].includes(err.status)) return;
    }
    if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
}
