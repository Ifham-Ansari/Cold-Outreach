"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Layers, Pencil } from "lucide-react";
import { api, EMAIL_KEYS, errorText, type BulkOverview, type BulkPreview, type BulkSender, type BulkStatus, type BulkTarget, type CampaignStatus, type EmailKey } from "@/lib/api";
import { onCampaignUpdate, onReconnect } from "@/lib/live";
import { formatCountdown, formatDate, formatDateTime, formatDuration, formatNumber, senderLabel } from "@/lib/format";
import { emailLabel, inSentence, stepLabel, stepOfEmail, useServerNow } from "@/lib/sequence";
import { InitialDayHint } from "./account-page";
import { Alert, Badge, Button, cx, EmptyState, Field, Input, PageHeader, ProgressBar, Segmented, selectClass as baseSelectClass, SenderName, Skeleton, surface, Textarea, useNotifications } from "./ui";

type Tone = "neutral" | "success" | "danger" | "warning" | "info";

const STATUS: Record<BulkStatus, { label: string; tone: Tone }> = {
  ready: { label: "Ready", tone: "neutral" },
  scheduled: { label: "Scheduled", tone: "info" },
  waiting: { label: "Waiting", tone: "warning" },
  sending: { label: "Sending", tone: "info" },
  paused: { label: "Paused", tone: "warning" },
  completed: { label: "Completed", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
};

/** A bulk send in these states is in progress; its settings can't be changed. */
const IN_PROGRESS: BulkStatus[] = ["scheduled", "waiting", "sending", "paused"];
const DELAY_PRESETS = [30, 60, 90];
const selectClass = cx(baseSelectClass, "w-full");
const NOTES_MAX = 2000;

/** Every sender in one place: pick the leads, email, rows and start time for each, and start them from here. */
export function BulkSendPage({ onOpenAccount, onImport, onAddSender }: { onOpenAccount: (accountId: string) => void; onImport: () => void; onAddSender: () => void }) {
  const [data, setData] = useState<BulkOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [now, syncClock] = useServerNow();
  // One request at a time: changes pushed while it loads are picked up by a single request after it.
  const loading = useRef(false);
  const stale = useRef(false);
  const refresh = useCallback(
    function load() {
      if (loading.current) {
        stale.current = true;
        return;
      }
      loading.current = true;
      api.bulk
        .overview()
        .then((next) => {
          syncClock(next.now);
          setData(next);
          setError(null);
        })
        .catch((err) => setError(errorText(err)))
        .finally(() => {
          loading.current = false;
          if (stale.current) {
            stale.current = false;
            load();
          }
        });
    },
    [syncClock],
  );
  useEffect(() => refresh(), [refresh]);

  // The backend pushes every campaign change (see lib/live). The page reloads for progress of any send
  // through a row range, which moves that file's Last Sent Row whether it was started here or on the
  // Campaigns page, and for any campaign starting or ending, since a bulk send waits while its sender
  // sends something else.
  useEffect(() => {
    const seen = new Map<string, CampaignStatus>();
    return onCampaignUpdate((campaign) => {
      const changed = seen.get(campaign.id) !== campaign.status;
      seen.set(campaign.id, campaign.status);
      if (campaign.fromRow !== null || changed) refresh();
    });
  }, [refresh]);
  useEffect(() => onReconnect(refresh), [refresh]);

  const count = (...statuses: BulkStatus[]) => data?.senders.filter((sender) => statuses.includes(sender.status)).length ?? 0;

  return (
    <div className="animate-fade-up space-y-6">
      <PageHeader
        eyebrow="Sending"
        title="Bulk Send Control Center"
        description="Every sender in one place. For each one, pick the lead file, the email, the rows and when to start. Each sender uses the emails saved on its own page, and emails go out one at a time with the delay you set."
        actions={
          data && (
            <div className="flex flex-wrap gap-2 text-sm">
              <Chip>{formatNumber(data.senders.length)} senders</Chip>
              <Chip>{formatNumber(count("sending"))} sending</Chip>
              <Chip>{formatNumber(count("scheduled", "waiting"))} scheduled</Chip>
              <Chip>{formatNumber(count("paused"))} paused</Chip>
            </div>
          )
        }
      />

      <Alert tone="info">
        Sending runs on the server, whether or not this app is open. A scheduled send starts at its time by itself. If the server restarts, sending picks up where it left off. Nothing is sent twice.
      </Alert>
      {error && <Alert tone="danger">{error}</Alert>}
      {!data && !error && (
        <div className="space-y-3">
          {[0, 1, 2].map((card) => (
            <div key={card} className={cx(surface, "px-4 py-4")}>
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-2">
                  <Skeleton className="h-3.5 w-44" />
                  <Skeleton className="h-2.5 w-32" />
                </div>
                <Skeleton className="h-9 w-36 rounded-lg" />
              </div>
            </div>
          ))}
        </div>
      )}
      {data && data.senders.length === 0 && (
        <div className={surface}>
          <EmptyState
            icon={<Layers />}
            title="No sender accounts yet"
            description="Add the mailbox you send from and it appears here with its lead files and schedule."
            action={
              <Button variant="primary" onClick={onAddSender}>
                Add a sender account
              </Button>
            }
          />
        </div>
      )}
      <div className="space-y-3">
        {data?.senders.map((sender) => (
          <SenderCard
            key={sender.account.id}
            sender={sender}
            now={now}
            open={openId === sender.account.id}
            onToggle={() => setOpenId((current) => (current === sender.account.id ? null : sender.account.id))}
            onChanged={refresh}
            onStarted={() => {
              setOpenId(null);
              refresh();
            }}
            onOpenAccount={onOpenAccount}
            onImport={onImport}
          />
        ))}
      </div>
    </div>
  );
}

function formatTime(iso: string) {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** "Today", "Tomorrow" or the date, in the browser's time zone. */
function dayLabel(iso: string, now: number) {
  const day = (ms: number) => new Date(ms).toDateString();
  if (day(Date.parse(iso)) === day(now)) return "Today";
  if (day(Date.parse(iso)) === day(now + 24 * 60 * 60 * 1000)) return "Tomorrow";
  return formatDate(iso);
}

function Chip({ children }: { children: ReactNode }) {
  return <span className="rounded-full border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-600 shadow-xs">{children}</span>;
}

/** What the sender's row shows: its bulk send in progress, or what the next one would start with. */
function rowValues(sender: BulkSender) {
  const { campaign, settings, files, status } = sender;
  const current = campaign && IN_PROGRESS.includes(status) ? campaign : null;
  const file = files.find((f) => f.id === (current?.listId ?? settings?.listId)) ?? files[0] ?? null;
  const email: EmailKey = current ? (current.email ?? current.step) : (settings?.step ?? "initial");
  // Both versions of the initial email share one Last Sent Row: it tracks the step, not the version.
  const step = stepOfEmail(email);
  const lastSent = file?.lastSentRows[step] ?? 0;
  return {
    current,
    file,
    email,
    step,
    lastSent,
    fromRow: current ? current.fromRow : file ? Math.min(lastSent + 1, file.rows) : null,
    toRow: current ? current.toRow : (file?.rows ?? null),
    delay: current?.delaySeconds ?? settings?.delaySeconds ?? sender.defaultDelaySeconds,
  };
}

function SenderCard({
  sender,
  now,
  open,
  onToggle,
  onChanged,
  onStarted,
  onOpenAccount,
  onImport,
}: {
  sender: BulkSender;
  now: number;
  open: boolean;
  onToggle: () => void;
  onChanged: () => void;
  onStarted: () => void;
  onOpenAccount: (accountId: string) => void;
  onImport: () => void;
}) {
  const { confirm } = useNotifications();
  const [busy, setBusy] = useState<"pause" | "resume" | "cancel" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [editingNotes, setEditingNotes] = useState(false);
  const { account, files, status, campaign } = sender;
  const values = rowValues(sender);
  const inProgress = IN_PROGRESS.includes(status);
  const panelId = `bulk-${account.id}`;

  async function act(action: "pause" | "resume" | "cancel") {
    if (!campaign) return;
    if (action === "cancel") {
      const scheduled = status === "scheduled" || status === "waiting";
      const ok = await confirm({
        title: scheduled ? "Unschedule this send?" : "Stop this bulk send?",
        description: scheduled
          ? "Nothing has been sent yet. You can set it up again at any time."
          : "Emails already sent stay sent. The remaining rows are not sent, and the Last Sent Row shows where to start again.",
        confirmLabel: scheduled ? "Unschedule" : "Stop sending",
        tone: "danger",
      });
      if (!ok) return;
    }
    setBusy(action);
    setActionError(null);
    try {
      await api.campaigns[action](campaign.id);
      onChanged();
    } catch (err) {
      setActionError(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  const startAt = values.current?.startAt ?? null;
  const upcoming = status === "scheduled" || status === "waiting";

  return (
    <section className={cx(surface, "overflow-hidden transition-shadow duration-200 ease-out-soft hover:shadow-card-hover")}>
      <div className="grid grid-cols-2 gap-x-4 gap-y-3 px-4 py-4 sm:grid-cols-4 xl:grid-cols-[minmax(9rem,1.1fr)_minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1fr)_repeat(3,minmax(0,0.8fr))_minmax(0,1.1fr)_minmax(8rem,1.6fr)_9.5rem] xl:items-center xl:gap-x-3">
        <div className="col-span-2 min-w-0 sm:col-span-4 xl:col-span-1">
          <SenderName account={account} />
          <p className="mt-0.5 truncate text-xs text-zinc-500">
            {files.length ? `${files.length} lead file${files.length === 1 ? "" : "s"}` : "No lead files assigned"}
          </p>
        </div>
        <Stat label="Assigned leads">{formatNumber(sender.assignedLeads)}</Stat>
        <Stat label="Status">
          <Badge tone={STATUS[status].tone}>{STATUS[status].label}</Badge>
        </Stat>
        <Stat label="Time" hint={startAt ? (upcoming ? dayLabel(startAt, now) : "Started") : undefined} title={startAt ? formatDateTime(startAt) : undefined}>
          {startAt ? formatTime(startAt) : "Now"}
        </Stat>
        <Stat label="Delay">{values.delay} sec</Stat>
        <Stat label="Start row">{values.fromRow ?? "—"}</Stat>
        <Stat label="End row">{values.toRow ?? "—"}</Stat>
        <Stat label="Last sent row" hint={values.file ? `${values.file.fileName} · ${stepLabel(values.step)}` : undefined}>
          {values.file ? values.lastSent : "—"}
        </Stat>
        <div className="col-span-2 min-w-0 sm:col-span-4 xl:col-span-1">
          <p className="truncate text-xs text-zinc-500">Notes</p>
          <div className="mt-0.5 flex min-w-0 items-start gap-1">
            <span className={cx("line-clamp-2 min-w-0 break-words text-sm", sender.notes ? "text-zinc-900" : "text-zinc-400")} title={sender.notes || undefined}>
              {sender.notes || "No notes"}
            </span>
            <button
              type="button"
              onClick={() => setEditingNotes((editing) => !editing)}
              className="shrink-0 rounded-md p-1 text-zinc-400 transition-colors duration-150 hover:bg-zinc-100 hover:text-indigo-700"
              title="Edit notes"
              aria-label={`Edit notes for ${senderLabel(account)}`}
              aria-expanded={editingNotes}
            >
              <Pencil className="size-3.5" />
            </button>
          </div>
        </div>
        <div className="col-span-2 flex flex-wrap justify-end gap-2 sm:col-span-4 xl:col-span-1">
          {files.length === 0 && !inProgress ? (
            <Button onClick={onImport}>Assign leads</Button>
          ) : status === "sending" ? (
            <>
              <Button size="sm" busy={busy === "pause"} disabled={campaign?.cancelRequested} onClick={() => act("pause")}>
                Pause
              </Button>
              <Button size="sm" variant="danger" busy={busy === "cancel"} disabled={campaign?.cancelRequested} onClick={() => act("cancel")}>
                Stop
              </Button>
            </>
          ) : status === "paused" ? (
            <>
              <Button size="sm" variant="primary" busy={busy === "resume"} onClick={() => act("resume")}>
                Resume
              </Button>
              <Button size="sm" variant="danger" busy={busy === "cancel"} onClick={() => act("cancel")}>
                Stop
              </Button>
            </>
          ) : inProgress ? (
            <Button size="sm" variant="danger" busy={busy === "cancel"} onClick={() => act("cancel")}>
              Unschedule
            </Button>
          ) : (
            <Button variant={open ? "secondary" : "primary"} onClick={onToggle} aria-expanded={open} aria-controls={panelId}>
              {open ? "Close" : "Configure & Send"}
            </Button>
          )}
        </div>
      </div>

      {editingNotes && <NotesEditor sender={sender} onClose={() => setEditingNotes(false)} onSaved={() => { setEditingNotes(false); onChanged(); }} />}
      {actionError && (
        <div className="px-4 pb-3">
          <Alert tone="danger">{actionError}</Alert>
        </div>
      )}
      {campaign && status !== "ready" && <Progress sender={sender} lastSent={values.lastSent} now={now} />}
      {open && !inProgress && files.length > 0 && (
        <div id={panelId}>
          <ConfigPanel sender={sender} now={now} onStarted={onStarted} onOpenAccount={onOpenAccount} />
        </div>
      )}
    </section>
  );
}

/** Edits the sender's notes, saved in the database. */
function NotesEditor({ sender, onClose, onSaved }: { sender: BulkSender; onClose: () => void; onSaved: () => void }) {
  const { toast } = useNotifications();
  const [value, setValue] = useState(sender.notes);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await api.bulk.saveNotes(sender.account.id, value);
      toast("Notes saved.", "success");
      onSaved();
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  }

  return (
    <div className="space-y-2 border-t border-zinc-100 bg-zinc-50/60 px-4 py-3.5">
      <label className="block">
        <span className="mb-1 block text-sm font-medium text-zinc-700">Notes for {senderLabel(sender.account)}</span>
        <Textarea
          rows={3}
          maxLength={NOTES_MAX}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="Anything to remember about this sender, e.g. daily limit, which files are next…"
          autoFocus
        />
      </label>
      {error && <Alert tone="danger">{error}</Alert>}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="primary" busy={saving} onClick={save}>
          Save notes
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <span className="ml-auto text-xs tabular-nums text-zinc-400">
          {formatNumber(value.length)} / {formatNumber(NOTES_MAX)}
        </span>
      </div>
    </div>
  );
}

function Stat({ label, hint, title, children }: { label: string; hint?: string; title?: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="truncate text-xs text-zinc-500">{label}</p>
      <div className="mt-0.5 truncate text-sm font-medium tabular-nums text-zinc-900" title={title}>
        {children}
      </div>
      {hint && (
        <p className="truncate text-xs text-zinc-400" title={hint}>
          {hint}
        </p>
      )}
    </div>
  );
}

/** The sender's bulk send: live progress while it runs, or how the last one ended. */
function Progress({ sender, lastSent, now }: { sender: BulkSender; lastSent: number; now: number }) {
  const campaign = sender.campaign!;
  const { status } = sender;
  const scope = `${emailLabel(campaign.email ?? campaign.step)} · Rows ${campaign.fromRow}–${campaign.toRow} · ${campaign.listName}`;
  const processed = campaign.sent + campaign.failed + campaign.skipped;
  const remaining = Math.max(0, campaign.total - processed);
  const nextRow = Math.min(campaign.processedThrough + 1, campaign.toRow ?? campaign.processedThrough + 1);

  if (status === "scheduled" || status === "waiting") {
    return (
      <Strip>
        <p className="text-sm text-zinc-700">
          <span className="font-medium text-zinc-900">{scope}</span> · {formatNumber(campaign.toSend)} email{campaign.toSend === 1 ? "" : "s"} planned, about every {campaign.delaySeconds} seconds.
        </p>
        <p className="text-sm text-indigo-700">
          {status === "scheduled"
            ? `Starts ${formatDateTime(campaign.startAt!)} (in ${formatCountdown(campaign.startAt!, now)}).`
            : sender.busyWith
              ? `Start time reached. Waiting for “${sender.busyWith}” to finish, then it starts.`
              : "Start time reached. Starting…"}
        </p>
      </Strip>
    );
  }

  if (status === "completed" || status === "failed") {
    return (
      <Strip>
        <p className="text-sm text-zinc-700">
          <span className="font-medium text-zinc-900">Last bulk send:</span> {scope} · {formatNumber(campaign.sent)} sent · {formatNumber(campaign.failed)} failed ·{" "}
          {formatNumber(campaign.skipped)} skipped{campaign.finishedAt ? ` · finished ${formatDateTime(campaign.finishedAt)}` : ""}
        </p>
        {campaign.failed > 0 && status === "completed" && (
          <p className="text-sm text-amber-700">Failed leads were not marked as sent. Start again from row {lastSent + 1} to retry them; leads that already got this email are skipped.</p>
        )}
        {campaign.error && <Alert tone="danger">{campaign.error}</Alert>}
      </Strip>
    );
  }

  const secondsToNext = campaign.nextSendAt ? Math.max(0, Math.ceil((Date.parse(campaign.nextSendAt) - now) / 1000)) : null;
  return (
    <Strip>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <span className="font-medium text-zinc-900">{scope}</span>
        <span className="tabular-nums text-zinc-700">
          Sending {Math.min(nextRow, campaign.toRow ?? nextRow)} / {campaign.toRow}
        </span>
        <span className="ml-auto text-indigo-700">
          {status === "paused"
            ? `Paused. Resuming carries on from row ${nextRow}.`
            : campaign.cancelRequested
              ? "Stopping…"
              : secondsToNext !== null
                ? `Next email in ${formatDuration(secondsToNext)}`
                : campaign.currentRow
                  ? `Sending row ${campaign.currentRow}…`
                  : "Starting…"}
        </span>
      </div>
      <ProgressBar value={campaign.total ? processed / campaign.total : 0} />
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3 lg:grid-cols-6">
        <Figure label="Sent">
          {formatNumber(campaign.sent)} of {formatNumber(campaign.toSend)}
        </Figure>
        <Figure label="Remaining">{formatNumber(remaining)} rows</Figure>
        <Figure label="Current row">{campaign.currentRow ?? nextRow}</Figure>
        <Figure label="Last sent row">{lastSent}</Figure>
        <Figure label="Failed" tone={campaign.failed ? "text-red-700" : undefined}>
          {formatNumber(campaign.failed)}
        </Figure>
        <Figure label="Skipped">{formatNumber(campaign.skipped)}</Figure>
      </dl>
    </Strip>
  );
}

function Strip({ children }: { children: ReactNode }) {
  return <div className="space-y-2 border-t border-zinc-100 bg-zinc-50/60 px-4 py-3.5">{children}</div>;
}

function Figure({ label, tone, children }: { label: string; tone?: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-zinc-500">{label}</dt>
      <dd className={cx("font-medium tabular-nums", tone ?? "text-zinc-900")}>{children}</dd>
    </div>
  );
}

interface Form {
  listId: string;
  /** The email to send: either version of the initial email, or a follow-up. */
  step: EmailKey;
  when: "now" | "later";
  /** datetime-local value, in the browser's time zone. */
  startAt: string;
  delay: string;
  fromRow: string;
  toRow: string;
}

function initialForm(sender: BulkSender): Form {
  const values = rowValues(sender);
  const nextHour = new Date();
  nextHour.setHours(nextHour.getHours() + 1, 0, 0, 0);
  return {
    listId: values.file?.id ?? "",
    step: values.email,
    when: "now",
    startAt: toLocalInput(nextHour.getTime()),
    delay: String(values.delay),
    fromRow: String(values.fromRow ?? 1),
    toRow: String(values.toRow ?? 1),
  };
}

function toLocalInput(ms: number) {
  const date = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Settings for the sender's next bulk send, with what it would send and the saved email it would use. */
function ConfigPanel({ sender, now, onStarted, onOpenAccount }: { sender: BulkSender; now: number; onStarted: () => void; onOpenAccount: (accountId: string) => void }) {
  const { confirm, toast } = useNotifications();
  const [form, setForm] = useState<Form>(() => initialForm(sender));
  const [preview, setPreview] = useState<{ key: string; value: BulkPreview | null; error: string | null } | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const { account } = sender;
  const name = account.fromName || account.email;

  const file = sender.files.find((f) => f.id === form.listId) ?? sender.files[0];
  const label = emailLabel(form.step);
  const step = stepOfEmail(form.step);
  const lastSent = file.lastSentRows[step];
  const fromRow = Number(form.fromRow);
  const toRow = Number(form.toRow);
  const delay = Number(form.delay);
  const startAt = form.when === "later" ? new Date(form.startAt) : null;

  const rangeProblem =
    !form.fromRow || !form.toRow || !Number.isInteger(fromRow) || !Number.isInteger(toRow) || fromRow < 1 || toRow < fromRow
      ? "Start row must be 1 or more and not after the end row."
      : toRow > file.rows
        ? `${file.fileName} only has ${formatNumber(file.rows)} rows.`
        : null;
  const timeProblem =
    startAt && Number.isNaN(startAt.getTime()) ? "Pick a start date and time." : startAt && startAt.getTime() <= now ? "Pick a time in the future, or start now." : null;
  const delayProblem = !Number.isInteger(delay) || delay < 5 || delay > 600 ? "The delay must be between 5 and 600 seconds." : null;

  const target: BulkTarget | null = rangeProblem || timeProblem ? null : { listId: file.id, step: form.step, fromRow, toRow, startAt: startAt?.toISOString() ?? null };
  const key = target ? JSON.stringify(target) : null;

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      api.bulk
        .preview(account.id, JSON.parse(key) as BulkTarget)
        .then((value) => !cancelled && setPreview({ key, value, error: null }))
        .catch((err) => !cancelled && setPreview({ key, value: null, error: errorText(err) }));
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key, account.id]);

  const current = preview && preview.key === key ? preview : null;
  const result = current?.value ?? null;
  const skipped = result ? result.total - result.toSend : 0;
  const blocker =
    rangeProblem ??
    timeProblem ??
    delayProblem ??
    current?.error ??
    result?.contentError ??
    (result && result.toSend === 0 ? `No lead in these rows can get the ${stepLabel(step).toLowerCase()} ${startAt ? "at that time" : "right now"}.` : null) ??
    (!result ? "Checking the leads…" : null);

  const update = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  // A new file or email starts from its own Last Sent Row.
  const choose = (listId: string, email: EmailKey) => {
    const next = sender.files.find((f) => f.id === listId) ?? file;
    const last = next.lastSentRows[stepOfEmail(email)];
    update({ listId: next.id, step: email, fromRow: String(Math.min(last + 1, next.rows)), toRow: String(next.rows) });
  };

  async function start() {
    if (!target || !result || blocker) return;
    const when = startAt ? formatDateTime(startAt.toISOString()) : null;
    const ok = await confirm({
      title: when ? `Schedule the ${inSentence(label)} for ${name}?` : `Send the ${inSentence(label)} from ${name}?`,
      description: `${formatNumber(result.toSend)} email${result.toSend === 1 ? "" : "s"} to rows ${fromRow}–${toRow} of ${file.fileName}, about every ${delay} seconds${when ? `, starting ${when}` : ""}. It uses the ${inSentence(label)} saved for ${name}. It sends from the server, so you can close this tab.`,
      confirmLabel: when ? "Schedule" : "Start sending",
      tone: "primary",
    });
    if (!ok) return;
    setStarting(true);
    setStartError(null);
    try {
      await api.bulk.start(account.id, { ...target, delaySeconds: delay });
      toast(when ? `Scheduled for ${when} from ${senderLabel(account)}.` : `Sending started from ${senderLabel(account)}.`, "success");
      onStarted();
    } catch (err) {
      setStartError(errorText(err));
      setStarting(false);
    }
  }

  return (
    <div className="animate-fade-in space-y-4 border-t border-zinc-100 bg-zinc-50/60 px-4 py-4">
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <p className="mb-1 text-sm font-medium text-zinc-700">Sender</p>
              <p className="truncate text-sm text-zinc-900">{senderLabel(account)}</p>
            </div>
            <Field label="Lead file">
              <select className={selectClass} value={file.id} onChange={(e) => choose(e.target.value, form.step)} disabled={sender.files.length === 1}>
                {sender.files.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.fileName} · {formatNumber(f.rows)} rows
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Email type">
              <select className={selectClass} value={form.step} onChange={(e) => choose(file.id, e.target.value as EmailKey)}>
                {EMAIL_KEYS.map((key) => (
                  <option key={key} value={key}>
                    {emailLabel(key)}
                  </option>
                ))}
              </select>
            </Field>
            <div className="-mt-1 sm:col-span-2">
              <InitialDayHint email={form.step} at={startAt && !timeProblem ? startAt.getTime() : now} onUse={(email) => choose(file.id, email)} />
            </div>
            <Field label="Start row">
              <Input type="number" min={1} max={file.rows} value={form.fromRow} onChange={(e) => update({ fromRow: e.target.value })} />
            </Field>
            <Field label="End row">
              <Input type="number" min={1} max={file.rows} value={form.toRow} onChange={(e) => update({ toRow: e.target.value })} />
            </Field>
          </div>

          <RowHint file={file} lastSent={lastSent} fromRow={fromRow} label={stepLabel(step)} />

          <div>
            <p className="mb-1 text-sm font-medium text-zinc-700">Delay between emails</p>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="number"
                min={5}
                max={600}
                value={form.delay}
                onChange={(e) => update({ delay: e.target.value })}
                className="w-24"
                aria-label="Seconds between emails"
              />
              <span className="text-sm text-zinc-600">seconds</span>
              {DELAY_PRESETS.map((seconds) => (
                <Button key={seconds} size="sm" variant={delay === seconds ? "secondary" : "ghost"} onClick={() => update({ delay: String(seconds) })}>
                  {seconds}s
                </Button>
              ))}
            </div>
          </div>

          <div>
            <p className="mb-1 text-sm font-medium text-zinc-700">Sending time</p>
            <div className="flex flex-wrap items-center gap-3">
              <Segmented
                value={form.when}
                onChange={(when) => update({ when })}
                options={[
                  { value: "now", label: "Start now" },
                  { value: "later", label: "Schedule" },
                ]}
              />
              {form.when === "later" && (
                <Input type="datetime-local" value={form.startAt} min={toLocalInput(now)} onChange={(e) => update({ startAt: e.target.value })} aria-label="Start date and time" />
              )}
            </div>
          </div>
        </div>

        <div className="space-y-3">
          <div className="rounded-xl border border-zinc-200/80 bg-white p-4 text-sm shadow-xs">
            <p className="text-xs font-medium tracking-wide text-zinc-500 uppercase">Leads</p>
            {result ? (
              <>
                <p className="mt-1 text-zinc-800">
                  <b className="tabular-nums">{formatNumber(result.total)}</b> rows selected · <b className="tabular-nums text-indigo-700">{formatNumber(result.toSend)}</b> will get
                  the {inSentence(label)} · <b className="tabular-nums">{formatNumber(skipped)}</b> skipped
                </p>
                {result.skipped.length > 0 && (
                  <ul className="mt-1 space-y-0.5 text-xs text-zinc-500">
                    {result.skipped.map((group) => (
                      <li key={group.reason}>
                        {group.reason}: {formatNumber(group.count)}
                      </li>
                    ))}
                  </ul>
                )}
                {result.nextDueAt && <p className="mt-1 text-xs text-zinc-500">The first lead that isn’t due yet becomes due {formatDateTime(result.nextDueAt)}.</p>}
                {toRow < file.rows && (
                  <p className="mt-1 text-xs text-zinc-500">
                    After this range: rows {formatNumber(toRow + 1)}–{formatNumber(file.rows)} of the file.
                  </p>
                )}
              </>
            ) : (
              <p className="mt-1 text-zinc-500">{rangeProblem ?? timeProblem ?? current?.error ?? "Checking the leads…"}</p>
            )}
          </div>

          <div className="rounded-xl border border-zinc-200/80 bg-white p-4 text-sm shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium tracking-wide text-zinc-500 uppercase">
                {result?.content?.source === "campaigns" ? "Campaigns page email · nothing saved for this sender yet" : `${label} saved for ${name}`}
              </p>
              <button type="button" onClick={() => onOpenAccount(account.id)} className="shrink-0 text-xs font-medium text-indigo-700 transition-colors duration-150 hover:text-indigo-600 hover:underline">
                Edit on sender page
              </button>
            </div>
            {result?.content ? (
              <>
                <p className="mt-1 font-medium text-zinc-900">{result.content.subject}</p>
                <div className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap text-zinc-700">{result.content.body}</div>
                {result.content.attachmentName && <p className="mt-2 text-xs text-zinc-500">Attachment: {result.content.attachmentName}</p>}
              </>
            ) : result?.contentError ? (
              <p className="mt-1 text-amber-700">{result.contentError}</p>
            ) : (
              <p className="mt-1 text-zinc-500">Loading the saved email…</p>
            )}
          </div>
        </div>
      </div>

      {startError && <Alert tone="danger">{startError}</Alert>}
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="primary" onClick={start} busy={starting} disabled={Boolean(blocker)} className="px-5">
          {startAt ? "Schedule send" : "Start sending"}
          {result && !blocker ? ` · ${formatNumber(result.toSend)} email${result.toSend === 1 ? "" : "s"}` : ""}
        </Button>
        {blocker && <span className="text-sm text-zinc-500">{blocker}</span>}
      </div>
    </div>
  );
}

function RowHint({ file, lastSent, fromRow, label }: { file: BulkSender["files"][number]; lastSent: number; fromRow: number; label: string }) {
  const text =
    lastSent >= file.rows
      ? `Every row of ${file.fileName} is done for the ${label.toLowerCase()}.`
      : Number.isInteger(fromRow) && fromRow > lastSent + 1
        ? `Rows ${lastSent + 1}–${fromRow - 1} haven’t had the ${label.toLowerCase()} yet and are not part of this send.`
        : Number.isInteger(fromRow) && fromRow <= lastSent
          ? `Rows up to ${lastSent} are already done. Leads that already got this email are skipped automatically.`
          : null;
  return (
    <p className="text-sm text-zinc-600">
      Last sent row: <b className="tabular-nums text-zinc-900">{lastSent}</b> <span className="text-zinc-400">({file.fileName} · {label})</span>
      {text && <span className={cx("mt-0.5 block text-xs", fromRow > lastSent + 1 ? "text-amber-700" : "text-zinc-500")}>{text}</span>}
    </p>
  );
}
