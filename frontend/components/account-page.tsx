"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, BellRing, Check } from "lucide-react";
import {
  api,
  CAMPAIGN_STEPS,
  EMAIL_KEYS,
  errorText,
  type Account,
  type AccountOutreach,
  type Campaign,
  type CampaignStatus,
  type CampaignStep,
  type EligibleLead,
  type EmailKey,
  type StepSummary,
} from "@/lib/api";
import { useAutosave } from "@/lib/autosave";
import { onCampaignUpdate, onReconnect, useLiveCampaign } from "@/lib/live";
import {
  accountDraftFromTemplate,
  accountInput,
  browserDraftsMigrated,
  draftFromTemplate,
  type AccountDraft,
  type StepContent,
} from "@/lib/draft";
import { formatCountdown, formatDateTime, formatNumber, senderLabel } from "@/lib/format";
import { emailLabel, initialEmailForDay, inSentence, STEP_STATUS, stepLabel, stepOfEmail, useServerNow } from "@/lib/sequence";
import { AssignedLeads } from "./assigned-leads";
import { AttachmentPicker, TemplateFields, TestEmail } from "./compose-panel";
import { CampaignProgress } from "./send-panel";
import { Alert, Badge, Button, cx, Input, SaveStatusText, Skeleton, SkeletonStats, Spinner, StatCard, surface, useNotifications } from "./ui";

export type AccountTab = "outreach" | "leads";

const PROVIDER_LABELS: Record<Account["provider"], string> = { gmail: "Gmail", zoho: "Zoho", custom: "SMTP" };
/** Rows rendered in the review table; selection controls still apply to every eligible lead. */
const REVIEW_ROWS_SHOWN = 1000;
const leadId = (lead: Pick<EligibleLead, "listId" | "row">) => `${lead.listId}:${lead.row}`;

/** One outreach email's page: its sequence and campaign progress, and the lead files assigned to it. */
export function AccountPage({
  accountId,
  tab,
  initialReview,
  onTabChange,
  onBack,
  onImport,
}: {
  accountId: string;
  tab: AccountTab;
  /** Opens this step's review straight away (from a notification). */
  initialReview?: CampaignStep | null;
  onTabChange: (tab: AccountTab) => void;
  onBack: () => void;
  onImport: () => void;
}) {
  const [data, setData] = useState<AccountOutreach | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [now, syncClock] = useServerNow();
  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let cancelled = false;
    api.outreach
      .account(accountId)
      .then((next) => {
        if (cancelled) return;
        syncClock(next.now);
        setData(next);
        setError(null);
      })
      .catch((err) => !cancelled && setError(errorText(err)));
    return () => {
      cancelled = true;
    };
  }, [accountId, version, syncClock]);

  // Eligibility is decided by the server. These only ask it again when something may have changed:
  // one of this sender's campaigns changed status, the connection came back, the tab became visible
  // again, or the next follow-up came due. Progress within a campaign is handled by OutreachTab.
  const statuses = useRef(new Map<string, CampaignStatus>());
  useEffect(() => {
    statuses.current = new Map(data?.campaigns.map((c) => [c.id, c.status]));
  }, [data]);
  useEffect(
    () =>
      onCampaignUpdate((campaign) => {
        if (campaign.accountId !== accountId || statuses.current.get(campaign.id) === campaign.status) return;
        statuses.current.set(campaign.id, campaign.status);
        refresh();
      }),
    [accountId, refresh],
  );
  useEffect(() => onReconnect(refresh), [refresh]);
  useEffect(() => {
    const onVisible = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [refresh]);
  const nextDueAt = data?.steps.map((step) => step.nextDueAt).filter((due): due is string => Boolean(due)).sort()[0];
  useEffect(() => {
    if (!data || !nextDueAt) return;
    const ms = Date.parse(nextDueAt) - Date.parse(data.now) + 1000;
    if (ms > 2 ** 31 - 1) return; // Beyond setTimeout's range (~24 days); a later visit fetches it anyway.
    const timer = setTimeout(refresh, Math.max(1000, ms));
    return () => clearTimeout(timer);
  }, [data, nextDueAt, refresh]);

  const account = data?.account;
  return (
    <div className="animate-fade-up space-y-5">
      <section className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="group -ml-2 mb-2 inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-zinc-500 transition-colors duration-150 hover:bg-zinc-100/80 hover:text-zinc-800"
          >
            <ArrowLeft className="size-3.5 transition-transform duration-200 ease-out-soft group-hover:-translate-x-0.5" /> All outreach emails
          </button>
          <p className="flex items-center gap-2 text-[0.69rem] font-semibold tracking-[0.16em] text-indigo-600 uppercase">
            <span aria-hidden className="h-px w-5 rounded-full bg-linear-to-r from-indigo-500 to-violet-400" />
            Outreach email
          </p>
          <h2 className="mt-2 truncate text-2xl font-semibold tracking-tight text-zinc-950">{account ? account.fromName || account.email : "Loading…"}</h2>
          {account && (
            <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-zinc-500">
              {account.fromName && <span>{account.email}</span>}
              <Badge>{PROVIDER_LABELS[account.provider]}</Badge>
              <span className="text-xs">{account.host}</span>
            </p>
          )}
        </div>
        {data && (
          <Badge tone={data.overview.status === "completed" ? "success" : data.overview.status === "in_progress" ? "info" : "neutral"}>
            {data.overview.status === "completed" ? "Campaign completed" : data.overview.status === "in_progress" ? "Campaign in progress" : "Campaign not started"}
          </Badge>
        )}
      </section>

      <div className="flex gap-1 border-b border-zinc-200/80" role="tablist">
        {(["outreach", "leads"] as AccountTab[]).map((item) => (
          <button
            key={item}
            type="button"
            role="tab"
            aria-selected={tab === item}
            onClick={() => onTabChange(item)}
            className={cx(
              "-mb-px border-b-2 px-3.5 py-2.5 text-sm font-medium transition-colors duration-150",
              tab === item ? "border-indigo-600 text-indigo-700" : "border-transparent text-zinc-500 hover:border-zinc-300 hover:text-zinc-900",
            )}
          >
            {item === "outreach" ? "Outreach" : `Assigned leads${data ? ` (${data.files.length})` : ""}`}
          </button>
        ))}
      </div>

      {error && <Alert tone="danger">{error}</Alert>}
      {!data && !error && (
        <div className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <SkeletonStats count={4} />
          </div>
          <div className={cx(surface, "space-y-3 px-5 py-5")}>
            <Skeleton className="h-3.5 w-40" />
            <Skeleton className="h-2.5 w-full max-w-xl" />
            <Skeleton className="h-40 w-full" />
          </div>
        </div>
      )}
      {data && tab === "outreach" && <OutreachTab key={data.account.id} data={data} now={now} refresh={refresh} initialReview={initialReview ?? null} onImport={onImport} />}
      {data && tab === "leads" && <AssignedLeads data={data} now={now} onImport={onImport} onChanged={refresh} />}
    </div>
  );
}

function OutreachTab({
  data,
  now,
  refresh,
  initialReview,
  onImport,
}: {
  data: AccountOutreach;
  now: number;
  refresh: () => void;
  initialReview: CampaignStep | null;
  onImport: () => void;
}) {
  const { account, steps, overview } = data;
  const [openStep, setOpenStep] = useState<EmailKey | null>(initialReview);
  const [reviewing, setReviewing] = useState<EmailKey | null>(initialReview);
  const [failedFor, setFailedFor] = useState<EmailKey | null>(null);

  // The sender's emails are saved in the database, so they're the same on every device.
  const [draft, setDraft] = useState<AccountDraft | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const draftRef = useRef<AccountDraft | null>(null);
  const { status: saveStatus, schedule: saveDraft } = useAutosave((value: AccountDraft) =>
    api.templates.saveAccount(account.id, accountInput(value)),
  );
  useEffect(() => {
    let cancelled = false;
    browserDraftsMigrated()
      .then(() => api.templates.account(account.id))
      .then(async (saved) => {
        // Until something is saved, the initial email starts from the Campaigns page email.
        const campaigns = saved.exists ? null : (await api.templates.campaigns()).template;
        if (cancelled) return;
        draftRef.current = accountDraftFromTemplate(saved.template, draftFromTemplate(campaigns));
        setDraft(draftRef.current);
      })
      .catch((err) => !cancelled && setDraftError(errorText(err)));
    return () => {
      cancelled = true;
    };
  }, [account.id]);

  function changeDraft(change: (current: AccountDraft) => AccountDraft) {
    if (!draftRef.current) return;
    draftRef.current = change(draftRef.current);
    setDraft(draftRef.current);
    saveDraft(draftRef.current);
  }

  // The latest campaign of this sender, while it runs and for a day after.
  const latest = data.campaigns[0];
  const showProgress =
    latest && (latest.status === "running" || (latest.finishedAt && Date.parse(latest.finishedAt) > Date.parse(data.now) - 24 * 60 * 60 * 1000));
  const campaign = useLiveCampaign(showProgress ? latest.id : null);
  // The sender's numbers change with every lead its campaign processes.
  const processed = campaign && { id: campaign.id, count: campaign.sent + campaign.failed + campaign.skipped };
  const lastProcessed = useRef<{ id: string; count: number } | null>(null);
  useEffect(() => {
    if (!processed) return;
    const last = lastProcessed.current;
    if (last?.id === processed.id && last.count !== processed.count) refresh();
    lastProcessed.current = processed;
    // processed is rebuilt every render; its id and count are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [processed?.id, processed?.count, refresh]);
  const busy = data.campaigns.some((c) => c.status === "running");
  const columns = [...new Set(data.files.flatMap((file) => file.columns))];

  function review(email: EmailKey) {
    setOpenStep(email);
    setReviewing(email);
    requestAnimationFrame(() => document.getElementById(`step-${email}`)?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  function updateStep(email: EmailKey, patch: Partial<StepContent>) {
    changeDraft((current) => ({ ...current, steps: { ...current.steps, [email]: { ...current.steps[email], ...patch } } }));
  }

  async function cancel(target: Campaign) {
    await api.campaigns.cancel(target.id).catch(() => undefined);
    refresh();
  }

  const ready = steps.filter((step) => step.step !== "initial" && step.ready > 0);

  return (
    <div className="space-y-5">
      {ready.map((step) => (
        <div
          key={step.step}
          className="flex flex-wrap items-center gap-3 rounded-xl border border-indigo-200/80 bg-linear-to-r from-indigo-50 to-violet-50/60 px-4 py-3.5 shadow-card"
        >
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-white text-indigo-600 shadow-xs ring-1 ring-indigo-600/10 ring-inset">
            <BellRing className="size-4.5" />
          </span>
          <p className="min-w-48 flex-1 text-sm font-medium text-indigo-950">
            {step.label} is ready to send for {formatNumber(step.ready)} lead{step.ready === 1 ? "" : "s"}.
          </p>
          <Button variant="primary" onClick={() => review(step.step)} disabled={busy} title={busy ? "Wait for the current campaign to finish." : undefined}>
            Review & Send {step.label}
          </Button>
        </div>
      ))}

      {data.files.length === 0 && (
        <Alert tone="warning">
          No lead files are assigned to {account.email} yet.{" "}
          <button type="button" className="font-medium underline" onClick={onImport}>
            Import or assign a file
          </button>{" "}
          to start.
        </Alert>
      )}

      {campaign && <CampaignProgress campaign={campaign} onCancel={() => cancel(campaign)} />}

      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Metric label="Current stage" value={overview.currentStep ? stepLabel(overview.currentStep) : "Not started"} detail={`${formatNumber(overview.contacted)} of ${formatNumber(overview.totalLeads)} leads contacted`} />
        <Metric
          label="Next step"
          value={overview.nextStep ? stepLabel(overview.nextStep) : "—"}
          detail={
            !overview.nextStep ? "Nothing scheduled" : overview.nextDueAt ? `Ready in ${formatCountdown(overview.nextDueAt, now)}` : "Ready now"
          }
          highlight={Boolean(overview.nextStep && !overview.nextDueAt && overview.readyCount)}
        />
        <Metric label="Eligible for next step" value={formatNumber(overview.readyCount)} detail={overview.nextStep ? `${stepLabel(overview.nextStep)}, ready now` : "—"} />
        <Metric label="Completed" value={formatNumber(overview.completed)} detail="Received all five follow-ups" />
      </section>

      <section className={cx(surface, "overflow-hidden")}>
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-100 px-5 py-4">
          <div>
            <h3 className="text-base font-semibold text-zinc-900">Email sequence</h3>
            <p className="mt-0.5 max-w-2xl text-sm text-zinc-500">
              There are two versions of the initial email, one for Mon, Thurs and Sat and one for Tues, Wed and Fri; each lead gets one of them. Each follow-up becomes ready a set number of days after the previous email was actually sent to that lead. Nothing is sent until you review and start it.
            </p>
          </div>
          {draft && (
            <div className="flex flex-col items-end gap-1">
              <label className="flex items-center gap-2 text-sm">
                <span className="text-zinc-700">Wait</span>
                <Input
                  type="number"
                  min={5}
                  max={600}
                  value={Number.isFinite(draft.delaySeconds) ? draft.delaySeconds : ""}
                  onChange={(e) => changeDraft((current) => ({ ...current, delaySeconds: e.target.valueAsNumber }))}
                  className="w-20"
                  aria-label="Seconds between emails"
                />
                <span className="text-zinc-700">seconds between emails</span>
              </label>
              <SaveStatusText status={saveStatus} />
            </div>
          )}
        </header>
        {draftError && (
          <div className="px-5 pt-4">
            <Alert tone="danger">Couldn’t load this sender’s saved emails: {draftError}</Alert>
          </div>
        )}
        <ol>
          {EMAIL_KEYS.map((key) => {
            // Both versions of the initial email show the initial step's progress.
            const step = steps.find((summary) => summary.step === stepOfEmail(key))!;
            const index = CAMPAIGN_STEPS.indexOf(step.step);
            return (
            <StepRow
              key={key}
              email={key}
              step={step}
              previous={steps[index - 1]}
              number={index + 1}
              now={now}
              isNext={overview.nextStep === step.step}
              isCurrent={overview.currentStep === step.step}
              busy={busy}
              open={openStep === key}
              onToggle={() => {
                setOpenStep(openStep === key ? null : key);
                setReviewing(null);
              }}
              onReview={() => review(key)}
              onShowFailed={() => setFailedFor(failedFor === key ? null : key)}
              failedPanel={
                failedFor === key ? <FailedLeadsPanel accountId={account.id} email={key} onClose={() => setFailedFor(null)} /> : null
              }
            >
              {!draft ? (
                <div className="mt-4 flex justify-center rounded-xl border border-zinc-200 bg-zinc-50/40 p-6">
                  {draftError ? <span className="text-sm text-red-600">The saved emails could not be loaded.</span> : <Spinner className="size-5 text-indigo-600" />}
                </div>
              ) : (
              <div className="mt-4 animate-fade-in space-y-4 rounded-xl border border-zinc-200 bg-zinc-50/40 p-4">
                <TemplateFields
                  content={draft.steps[key]}
                  onChange={(patch) => updateStep(key, patch)}
                  columns={columns}
                  subjectOptional={step.step !== "initial"}
                  subjectPlaceholder={step.step === "initial" ? "Quick idea for {{business_name}}" : "Leave blank to send without a subject"}
                />
                <AttachmentPicker content={draft.steps[key]} onChange={(patch) => updateStep(key, patch)} />
                <TestEmail content={draft.steps[key]} account={account} files={data.files} subjectOptional={step.step !== "initial"} />
                {reviewing === key && (
                  <ReviewPanel
                    account={account}
                    email={key}
                    content={draft.steps[key]}
                    delaySeconds={draft.delaySeconds}
                    busy={busy}
                    now={now}
                    onUseEmail={review}
                    onClose={() => setReviewing(null)}
                    onStarted={() => {
                      setReviewing(null);
                      refresh();
                    }}
                  />
                )}
              </div>
              )}
            </StepRow>
            );
          })}
        </ol>
      </section>
    </div>
  );
}

function StepRow({
  email,
  step,
  previous,
  number,
  now,
  isNext,
  isCurrent,
  busy,
  open,
  onToggle,
  onReview,
  onShowFailed,
  failedPanel,
  children,
}: {
  /** The email this row edits and sends; `step` is the progress of the step it is sent as. */
  email: EmailKey;
  step: StepSummary;
  previous: StepSummary | undefined;
  number: number;
  now: number;
  isNext: boolean;
  isCurrent: boolean;
  busy: boolean;
  open: boolean;
  onToggle: () => void;
  onReview: () => void;
  onShowFailed: () => void;
  failedPanel: React.ReactNode;
  children: React.ReactNode;
}) {
  const status = STEP_STATUS[step.status];
  const done = step.status === "sent" || step.status === "completed";
  const unavailable = busy
    ? "Wait for the current campaign to finish."
    : step.ready > 0
      ? null
      : step.step === "initial"
        ? step.total
          ? "Every lead has received the initial email."
          : "Assign a lead file first."
        : step.nextDueAt
          ? `Ready in ${formatCountdown(step.nextDueAt, now)}.`
          : `Send ${previous?.label.toLowerCase() ?? "the previous email"} first.`;

  return (
    <li
      id={`step-${email}`}
      className={cx(
        "scroll-mt-4 border-t border-zinc-100 px-5 py-4 transition-colors duration-150 first:border-t-0",
        isNext ? "bg-indigo-50/40" : "hover:bg-zinc-50/40",
      )}
    >
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <span
          className={cx(
            "flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
            done ? "bg-emerald-600 text-white" : step.status === "ready" || step.status === "sending" ? "bg-indigo-600 text-white" : step.status === "waiting" ? "bg-amber-100 text-amber-800" : "bg-zinc-100 text-zinc-500",
          )}
        >
          {done ? <Check className="size-4" /> : number}
        </span>
        <div className="min-w-48 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-zinc-900">{emailLabel(email)}</span>
            <Badge tone={status.tone}>{status.label}</Badge>
            {isCurrent && <span className="text-xs font-medium text-zinc-500">Current stage</span>}
            {isNext && <span className="text-xs font-semibold text-indigo-700">Up next</span>}
          </div>
          <p className="mt-0.5 text-xs text-zinc-500">
            {step.delayDays === null
              ? "Starts each lead's timeline when it is sent"
              : `${step.delayDays} day${step.delayDays === 1 ? "" : "s"} after ${previous?.label.toLowerCase() ?? "the previous email"} was sent`}
          </p>
        </div>
        <dl className="grid grid-cols-3 gap-5 text-xs">
          <Count label={step.step === "initial" ? "Total" : "Eligible"} value={step.total} />
          <Count label="Sent" value={step.sent} />
          <Count label="Remaining" value={step.remaining} />
        </dl>
        <p className="w-44 text-xs">
          {step.sending > 0 ? (
            <span className="font-medium text-indigo-700">{formatNumber(step.sending)} sending now</span>
          ) : step.ready > 0 ? (
            <span className="font-medium text-indigo-700">{formatNumber(step.ready)} ready now</span>
          ) : step.nextDueAt ? (
            <span className="text-amber-700" title={formatDateTime(step.nextDueAt)}>
              Next ready in {formatCountdown(step.nextDueAt, now)}
            </span>
          ) : (
            <span className="text-zinc-400">—</span>
          )}
          {step.failed > 0 && <span className="block text-red-600">{formatNumber(step.failed)} failed, can be retried</span>}
        </p>
        <div className="flex gap-2">
          {step.failed > 0 && (
            <Button size="sm" variant="ghost" onClick={onShowFailed}>
              View {formatNumber(step.failed)} failed
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onToggle}>
            {open ? "Close" : "Edit email"}
          </Button>
          <Button size="sm" variant={step.ready > 0 && !busy ? "primary" : "secondary"} disabled={Boolean(unavailable)} title={unavailable ?? undefined} onClick={onReview}>
            Review & send
          </Button>
        </div>
      </div>
      {open && children}
      {failedPanel}
    </li>
  );
}

function FailedLeadsPanel({ accountId, email, onClose }: { accountId: string; email: EmailKey; onClose: () => void }) {
  const step = stepOfEmail(email);
  const [leads, setLeads] = useState<EligibleLead[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.outreach
      .failed(accountId, step)
      .then((result) => {
        if (!cancelled) setLeads(result.leads);
      })
      .catch((err) => !cancelled && setError(errorText(err)));
    return () => {
      cancelled = true;
    };
  }, [accountId, step]);

  return (
    <div className="mt-4 overflow-hidden rounded-xl border border-red-200 bg-red-50/40">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-red-100 px-4 py-3">
        <div>
          <h4 className="text-sm font-semibold text-zinc-900">Failed emails for {emailLabel(email)}</h4>
          {leads && <p className="mt-0.5 text-xs text-zinc-600">{formatNumber(leads.length)} lead{leads.length === 1 ? "" : "s"} can be retried from this email.</p>}
        </div>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
      {error && <div className="p-4"><Alert tone="danger">{error}</Alert></div>}
      {!leads && !error && (
        <div className="flex justify-center py-6">
          <Spinner className="size-5 text-red-600" />
        </div>
      )}
      {leads && leads.length === 0 && <p className="px-4 py-5 text-sm text-zinc-600">No failed emails remain for this step.</p>}
      {leads && leads.length > 0 && (
        <div className="max-h-80 overflow-auto">
          <table className="w-full min-w-160 text-left text-sm">
            <thead className="sticky top-0 bg-red-50/95 text-xs font-medium tracking-wide text-zinc-500 uppercase backdrop-blur">
              <tr>
                <th className="px-4 py-2 font-medium">Lead</th>
                <th className="px-4 py-2 font-medium">Lead file</th>
                <th className="px-4 py-2 font-medium">Failure reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-red-100">
              {leads.map((lead) => (
                <tr key={leadId(lead)} className="hover:bg-red-50/60">
                  <td className="max-w-72 px-4 py-2">
                    <p className="truncate font-medium text-zinc-900">{lead.businessName || lead.email}</p>
                    <p className="truncate text-xs text-zinc-500">{lead.email}</p>
                  </td>
                  <td className="px-4 py-2 text-zinc-600">
                    {lead.fileName} <span className="text-xs text-zinc-400">row {lead.row}</span>
                  </td>
                  <td className="max-w-96 px-4 py-2 text-xs text-red-700" title={lead.note ?? undefined}>
                    <span className="line-clamp-2">{lead.note ?? "Send failed"}</span>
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

/** Points out when a version of the initial email is about to go out on a day meant for the other version. */
export function InitialDayHint({ email, at, onUse }: { email: EmailKey; at: number; onUse: (email: EmailKey) => void }) {
  const meant = initialEmailForDay(at);
  if (stepOfEmail(email) !== "initial" || !meant || meant === email) return null;
  const day = new Date(at).toLocaleDateString(undefined, { weekday: "long" });
  return (
    <p className="text-xs text-amber-700">
      {day} is a day for the {inSentence(emailLabel(meant))}.{" "}
      <button type="button" className="font-medium underline" onClick={() => onUse(meant)}>
        Use that one
      </button>
    </p>
  );
}

function ReviewPanel({
  account,
  email,
  content,
  delaySeconds,
  busy,
  now,
  onUseEmail,
  onClose,
  onStarted,
}: {
  account: Account;
  email: EmailKey;
  content: StepContent;
  delaySeconds: number;
  busy: boolean;
  now: number;
  /** Switches to reviewing another email, e.g. the version of the initial email meant for today. */
  onUseEmail: (email: EmailKey) => void;
  onClose: () => void;
  onStarted: () => void;
}) {
  const { confirm, toast } = useNotifications();
  const [leads, setLeads] = useState<EligibleLead[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [firstN, setFirstN] = useState(50);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const step = stepOfEmail(email);
  const label = inSentence(emailLabel(email));

  useEffect(() => {
    let cancelled = false;
    api.outreach
      .eligible(account.id, step)
      .then((result) => {
        if (cancelled) return;
        setLeads(result.leads);
        // Follow-ups start with every ready lead selected; the initial email with 50, a safe amount per day.
        setSelected(new Set((step === "initial" ? result.leads.slice(0, 50) : result.leads).map(leadId)));
      })
      .catch((err) => !cancelled && setError(errorText(err)));
    return () => {
      cancelled = true;
    };
  }, [account.id, step]);

  const count = selected.size;
  const blocker = step === "initial" && !content.subject.trim()
    ? "Write a subject."
    : !content.body.trim()
      ? "Write the email body."
      : content.attachmentChoice !== "none" && !content.attachment
        ? `Upload or pick the ${content.attachmentChoice}, or set the attachment to “None”.`
        : !Number.isInteger(delaySeconds) || delaySeconds < 5 || delaySeconds > 600
          ? "Delay must be between 5 and 600 seconds."
          : busy
            ? `${account.email} is already sending a campaign.`
            : count === 0
              ? "Select at least one lead."
              : null;

  function toggle(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function start() {
    if (blocker || !leads) return;
    if (
      !(await confirm({
        title: `Send ${label} to ${formatNumber(count)} lead${count === 1 ? "" : "s"}?`,
        description: `From ${senderLabel(account)}, about every ${delaySeconds} seconds. You can cancel at any time. It keeps sending even if you close this page.`,
        confirmLabel: `Send ${stepLabel(step).toLowerCase()}`,
        tone: "primary",
      }))
    )
      return;
    setStarting(true);
    setError(null);
    try {
      const campaign = await api.campaigns.startStep({
        accountId: account.id,
        step,
        ...(email !== step ? { email } : {}),
        leads: leads.filter((lead) => selected.has(leadId(lead))).map(({ listId, row }) => ({ listId, row })),
        subject: content.subject,
        body: content.body,
        attachmentId: content.attachmentChoice === "none" ? null : (content.attachment?.id ?? null),
        delaySeconds,
      });
      toast(`${emailLabel(email)} started for ${formatNumber(campaign.toSend)} lead${campaign.toSend === 1 ? "" : "s"}.`, "success");
      onStarted();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setStarting(false);
    }
  }

  const shown = leads?.slice(0, REVIEW_ROWS_SHOWN) ?? [];
  const allSelected = Boolean(leads?.length) && count === leads!.length;

  return (
    <div className="animate-fade-in space-y-3 rounded-xl border border-indigo-200/80 bg-indigo-50/40 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-semibold text-zinc-900">Review leads for {label}</h4>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close review
        </Button>
      </div>
      <InitialDayHint email={email} at={now} onUse={onUseEmail} />
      {error && <Alert tone="danger">{error}</Alert>}
      {!leads && !error && (
        <div className="flex justify-center py-6">
          <Spinner className="size-5 text-indigo-600" />
        </div>
      )}
      {leads && leads.length === 0 && <p className="text-sm text-zinc-600">No leads are ready for the {stepLabel(step).toLowerCase()} right now.</p>}
      {leads && leads.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-zinc-700">
              <b className="tabular-nums">{formatNumber(count)}</b> of {formatNumber(leads.length)} selected
            </span>
            <Button size="sm" onClick={() => setSelected(new Set(leads.map(leadId)))}>
              Select all
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
              Clear
            </Button>
            <span className="ml-auto flex items-center gap-2">
              <span className="text-zinc-600">Select first</span>
              <Input type="number" min={1} value={firstN} onChange={(e) => setFirstN(e.target.valueAsNumber)} className="w-20" aria-label="Number of leads to select" />
              <Button size="sm" disabled={!Number.isInteger(firstN) || firstN < 1} onClick={() => setSelected(new Set(leads.slice(0, firstN).map(leadId)))}>
                Select
              </Button>
            </span>
          </div>
          <div className="max-h-96 overflow-auto rounded-xl border border-zinc-200 bg-white">
            <table className="w-full min-w-160 text-left text-sm">
              <thead className="sticky top-0 z-10 bg-zinc-50/95 text-xs font-medium tracking-wide text-zinc-500 uppercase backdrop-blur">
                <tr>
                  <th className="w-10 px-3 py-2">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={() => setSelected(allSelected ? new Set() : new Set(leads.map(leadId)))}
                      className="size-4 accent-indigo-600"
                      aria-label="Select all leads"
                    />
                  </th>
                  <th className="px-3 py-2 font-medium">Lead</th>
                  <th className="px-3 py-2 font-medium">Lead file</th>
                  <th className="px-3 py-2 font-medium">{step === "initial" ? "Location" : "Previous email"}</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {shown.map((lead) => (
                  <tr key={leadId(lead)} onClick={() => toggle(leadId(lead))} className="cursor-pointer transition-colors duration-150 select-none hover:bg-zinc-50/70">
                    <td className="px-3 py-2">
                      <input
                        type="checkbox"
                        checked={selected.has(leadId(lead))}
                        onChange={() => toggle(leadId(lead))}
                        onClick={(e) => e.stopPropagation()}
                        className="size-4 accent-indigo-600"
                        aria-label={`Select ${lead.email}`}
                      />
                    </td>
                    <td className="max-w-64 px-3 py-2">
                      <p className="truncate font-medium text-zinc-900">{lead.businessName || lead.email}</p>
                      <p className="truncate text-xs text-zinc-500">{lead.email}</p>
                    </td>
                    <td className="px-3 py-2 text-zinc-600">
                      {lead.fileName} <span className="text-xs text-zinc-400">row {lead.row}</span>
                    </td>
                    <td className="px-3 py-2 text-zinc-600">{step === "initial" ? lead.location || "—" : lead.lastSentAt ? formatDateTime(lead.lastSentAt) : "—"}</td>
                    <td className="px-3 py-2">
                      {lead.state === "failed" ? (
                        <Badge tone="danger" title={lead.note ?? undefined}>
                          Failed, retry
                        </Badge>
                      ) : (
                        <Badge tone="info">{step === "initial" ? "Not sent" : "Ready"}</Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {leads.length > shown.length && (
              <p className="border-t border-zinc-100 px-3 py-2 text-xs text-zinc-500">
                Showing the first {formatNumber(shown.length)} of {formatNumber(leads.length)}. “Select all” and “Select first” include every lead.
              </p>
            )}
          </div>
          {account.provider === "gmail" && count > 400 && (
            <Alert tone="warning">Gmail allows about 500 emails a day (2,000 on Google Workspace). Sending more gets the account blocked for 24 hours. Select fewer leads.</Alert>
          )}
          {count > 100 && (
            <Alert tone="info">Large batches from a mailbox that doesn’t usually send much tend to land in spam. Consider 30–50 a day, increasing gradually.</Alert>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="primary" onClick={start} busy={starting} disabled={Boolean(blocker)}>
              Send {label} to {formatNumber(count)} lead{count === 1 ? "" : "s"}
            </Button>
            {blocker && <span className="text-sm text-zinc-500">{blocker}</span>}
          </div>
        </>
      )}
    </div>
  );
}

function Metric({ label, value, detail, highlight = false }: { label: string; value: string; detail: string; highlight?: boolean }) {
  return <StatCard label={label} value={value} detail={detail} highlight={highlight} />;
}

function Count({ label, value }: { label: string; value: number }) {
  return (
    <div className="min-w-14">
      <dt className="text-zinc-500">{label}</dt>
      <dd className="text-sm font-semibold tabular-nums text-zinc-900">{formatNumber(value)}</dd>
    </div>
  );
}
