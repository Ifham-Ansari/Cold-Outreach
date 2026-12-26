"use client";

import { useEffect, useRef, useState } from "react";
import { api, errorText, type Account, type Campaign, type CampaignStatus, type CampaignSummary, type EmailKey, type ListSummary } from "@/lib/api";
import { onCampaignUpdate, useLiveCampaign } from "@/lib/live";
import type { Draft } from "@/lib/draft";
import { formatBytes, formatDateTime, formatDuration, formatNumber, senderLabel } from "@/lib/format";
import type { RowRange } from "@/lib/range";
import { campaignScope, emailLabel, inSentence, stepOfEmail } from "@/lib/sequence";
import { Alert, Badge, Button, Card, cx, Input, ProgressBar, Step, useNotifications } from "./ui";

export const STATUS: Record<CampaignStatus, { label: string; tone: "info" | "success" | "neutral" | "danger" | "warning" }> = {
  scheduled: { label: "Scheduled", tone: "neutral" },
  running: { label: "Sending", tone: "info" },
  paused: { label: "Paused", tone: "warning" },
  completed: { label: "Completed", tone: "success" },
  cancelled: { label: "Cancelled", tone: "neutral" },
  stopped: { label: "Stopped", tone: "danger" },
  interrupted: { label: "Interrupted", tone: "warning" },
};

const REVIEW_HINT = "Emails go out one by one with a pause in between, so your mailbox isn’t flagged.";

/** How many rows of the range get the email, and why the others are skipped. */
interface RangeCheck {
  total: number;
  toSend: number;
  skipped: string[];
}

export function SendPanel({
  account,
  list,
  range,
  rangeError,
  draft,
  email = "initial",
  onDraftChange,
  rowsVersion,
  onRowsChanged,
  numbered = true,
  history = false,
}: {
  account: Account | null;
  list: ListSummary | null;
  range: RowRange | null;
  rangeError: string | null;
  /** The email to send (subject, body, attachment) and the pause between emails. */
  draft: Draft;
  /** Which email of the sequence it is: either version of the initial email, or a follow-up. */
  email?: EmailKey;
  onDraftChange: (patch: Partial<Draft>) => void;
  rowsVersion: number;
  onRowsChanged: () => void;
  /** The Campaigns page shows this as step 3 of the flow; the History page shows it on its own. */
  numbered?: boolean;
  /** History separates the current send from the most recently completed campaigns. */
  history?: boolean;
}) {
  const { confirm, toast } = useNotifications();
  const [stats, setStats] = useState<{ key: string; value: RangeCheck | null; error: string | null } | null>(null);
  const [campaigns, setCampaigns] = useState<CampaignSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const lastAttempts = useRef(0);

  const initial = stepOfEmail(email) === "initial";
  const label = inSentence(emailLabel(email));
  // A follow-up only goes to leads that are due for it, which depends on the sender's leads.
  const statsKey =
    list && range && (initial || account) ? `${account?.id}:${list.id}:${list.deleted ?? 0}:${range.from}:${range.to}:${email}:${initial && draft.skipAlreadySent}:${rowsVersion}` : null;
  const currentStats = stats && stats.key === statsKey ? stats : null;

  useEffect(() => {
    if (!list || !range || !statsKey) return;
    const timer = setTimeout(() => {
      const check: Promise<RangeCheck> = initial
        ? api.contacts.range(list.id, range.from, range.to, draft.skipAlreadySent).then((value) => ({
            total: value.total,
            toSend: value.toSend,
            skipped: [
              value.invalid && `${value.invalid} invalid`,
              value.alreadySent && `${value.alreadySent} already emailed`,
              value.duplicates && `${value.duplicates} duplicates`,
              value.unsubscribed && `${value.unsubscribed} unsubscribed`,
              value.deleted && `${value.deleted} deleted`,
              value.outOfCampaign && `${value.outOfCampaign} out from campaign`,
            ].filter((reason): reason is string => Boolean(reason)),
          }))
        : api.bulk.preview(account!.id, { listId: list.id, step: email, fromRow: range.from, toRow: range.to, startAt: null }).then((value) => ({
            total: value.total,
            toSend: value.toSend,
            skipped: value.skipped.map((group) => `${inSentence(group.reason)} (${formatNumber(group.count)})`),
          }));
      check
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

  // The campaign shown, kept up to date by the backend (see lib/live). The lead table refreshes as rows are sent.
  const active = useLiveCampaign(activeId);
  const attempts = active ? active.sent + active.failed : null;
  useEffect(() => {
    if (attempts === null || attempts === lastAttempts.current) return;
    lastAttempts.current = attempts;
    onRowsChanged();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempts]);

  // The backend sends every campaign and pushes each change, whichever page started it.
  useEffect(
    () =>
      onCampaignUpdate((campaign) => {
        setCampaigns((list) => (list.some((c) => c.id === campaign.id) ? list.map((c) => (c.id === campaign.id ? campaign : c)) : [campaign, ...list]));
        if (campaign.status !== "running") onRowsChanged();
      }),
    [onRowsChanged],
  );

  const attachment = draft.attachmentChoice === "none" ? null : draft.attachment;
  const busySender = account && campaigns.find((c) => c.status === "running" && c.accountId === account.id);
  const toSend = currentStats?.value?.toSend ?? null;
  const runningCampaigns = campaigns.filter((campaign) => campaign.status === "running");
  const recentCompleted = campaigns.filter((campaign) => campaign.status === "completed").slice(0, 15);

  const blocker = !account
    ? "Choose a sender at the top of the Campaigns page."
    : !list
      ? "Choose a lead file at the top of the Campaigns page."
      : !range
        ? (rangeError ?? "Choose the rows to send to (From and To) in the lead table.")
        : (initial && !draft.subject.trim()) || !draft.body.trim()
          ? `Write the ${label} on the sender’s page under Outreach Emails first.`
          : draft.attachmentChoice !== "none" && !draft.attachment
            ? `The saved ${label} needs its ${draft.attachmentChoice} picked again on the sender’s page, or its attachment set to “None”.`
            : !Number.isInteger(draft.delaySeconds) || draft.delaySeconds < 5 || draft.delaySeconds > 600
              ? "Delay must be between 5 and 600 seconds."
              : busySender
                ? `${account.email} is already sending a campaign.`
                : toSend === 0
                  ? initial
                    ? "Nothing to send in this range — all rows are invalid, duplicates or already emailed."
                    : `No lead in these rows can get the ${label} right now.`
                  : null;

  async function start() {
    if (blocker || !account || !list || !range) return;
    const count = toSend ?? range.to - range.from + 1;
    if (!(await confirm({
      title: `Send ${formatNumber(count)} emails?`,
      description: `Send the ${label} from ${senderLabel(account)} to rows ${range.from}–${range.to} of ${list.fileName}. Emails are sent about every ${draft.delaySeconds} seconds and can be cancelled at any time. It keeps sending even if you close this page.`,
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
        email,
      });
      lastAttempts.current = 0;
      // The socket may have added it already.
      setCampaigns((list) => [campaign, ...list.filter((c) => c.id !== campaign.id)]);
      setActiveId(campaign.id);
      toast("Campaign started.", "success");
    } catch (err) {
      setStartError(errorText(err));
    } finally {
      setStarting(false);
    }
  }

  async function cancel(campaign: Pick<Campaign, "id">) {
    if (!(await confirm({ title: "Stop campaign?", description: "Emails already sent cannot be unsent.", confirmLabel: "Stop campaign", tone: "danger" }))) return;
    try {
      await api.campaigns.cancel(campaign.id);
      toast("Campaign stopped.", "info");
    } catch (err) {
      setStartError(errorText(err));
    }
  }

  const review = (
    <div className="space-y-5">
      <dl className="grid gap-x-6 gap-y-4 rounded-xl border border-zinc-200/70 bg-zinc-50/40 px-4 py-4 text-sm sm:grid-cols-2">
        <Summary label="From">{account ? senderLabel(account) : <Missing />}</Summary>
        <Summary label="Email">{emailLabel(email)}</Summary>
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
                <span className="text-zinc-500"> · skipping {currentStats.value.skipped.join(", ")}</span>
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

      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border border-zinc-200/70 bg-zinc-50/60 px-3.5 py-3 text-sm">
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
        {initial ? (
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={draft.skipAlreadySent}
              onChange={(e) => onDraftChange({ skipAlreadySent: e.target.checked })}
              className="size-4 accent-indigo-600"
            />
            <span className="text-zinc-700">Skip businesses already emailed from this list</span>
          </label>
        ) : (
          <span className="text-zinc-600">Only leads due for the {label} get it; nobody gets it twice.</span>
        )}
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

      {history && runningCampaigns.length > 0 && (
        <div>
          <h3 className="mb-2 text-sm font-semibold tracking-tight text-zinc-900">Current sending campaigns</h3>
          <div className="space-y-3">
            {runningCampaigns.map((campaign) => (
              <CampaignProgress key={campaign.id} campaign={campaign} onCancel={() => cancel(campaign)} />
            ))}
          </div>
        </div>
      )}

      {!history && active && (
        <div>
          <CampaignProgress campaign={active} onCancel={() => cancel(active)} />
        </div>
      )}

      {(history ? recentCompleted : campaigns).length > 0 && (
        <div>
          <h3 className="mb-2 text-sm font-semibold tracking-tight text-zinc-900">{history ? "Recent completed campaigns" : "Recent campaigns"}</h3>
          <ul className="divide-y divide-zinc-100 overflow-hidden rounded-xl border border-zinc-200">
            {(history ? recentCompleted : campaigns.slice(0, 8)).map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => !history && setActiveId(c.id)}
                  disabled={history}
                  className={cx(
                    "flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-3.5 py-2.5 text-left text-sm transition-colors duration-150",
                    !history && "hover:bg-zinc-50/70",
                    !history && c.id === activeId && "bg-indigo-50/60 hover:bg-indigo-50",
                  )}
                >
                  <Badge tone={STATUS[c.status].tone}>{STATUS[c.status].label}</Badge>
                  <span className="text-zinc-800">{campaignScope(c)}</span>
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
  );

  return numbered ? (
    <Step number={3} title="Review & send" description={REVIEW_HINT}>
      {review}
    </Step>
  ) : (
    <Card title="Review & send" subtitle={REVIEW_HINT}>
      {review}
    </Card>
  );
}

function Summary({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium tracking-wide text-zinc-500 uppercase">{label}</dt>
      <dd className="mt-1 truncate text-zinc-800">{children}</dd>
    </div>
  );
}

function Missing() {
  return <span className="text-zinc-400">—</span>;
}

export function CampaignProgress({ campaign, onCancel }: { campaign: Campaign | CampaignSummary; onCancel: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  const running = campaign.status === "running";

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);

  const processed = campaign.sent + campaign.failed + campaign.skipped;
  const secondsToNext = campaign.nextSendAt ? Math.max(0, Math.ceil((Date.parse(campaign.nextSendAt) - now) / 1000)) : null;
  const log = "log" in campaign ? [...(campaign.log ?? [])].reverse() : [];

  return (
    <div className="space-y-3 rounded-xl border border-zinc-200 bg-white p-4 shadow-xs">
      <div className="flex flex-wrap items-center gap-3">
        <Badge tone={STATUS[campaign.status].tone}>{STATUS[campaign.status].label}</Badge>
        <span className="text-sm text-zinc-700">
          {campaignScope(campaign)} · from {campaign.accountEmail}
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
          Sending runs on the server, so you can close this page or the browser. Progress shows here whenever it’s open.
        </Alert>
      )}

      {campaign.error && <Alert tone={campaign.status === "interrupted" ? "warning" : "danger"}>{campaign.error}</Alert>}

      {log.length > 0 && (
        <div className="max-h-72 overflow-auto rounded-lg border border-zinc-200">
          <table className="w-full min-w-140 text-left text-xs">
            <thead className="sticky top-0 bg-zinc-50/95 font-medium text-zinc-500 backdrop-blur">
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
