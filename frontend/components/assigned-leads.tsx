"use client";

import { useEffect, useState } from "react";
import { ArrowLeft, FileSpreadsheet } from "lucide-react";
import {
  api,
  CAMPAIGN_STEPS,
  errorText,
  type AccountOutreach,
  type CampaignStep,
  type FileProgress,
  type OutreachFilePage,
} from "@/lib/api";
import { formatCountdown, formatDate, formatDateTime, formatNumber } from "@/lib/format";
import { LEAD_STATE_TONE, stepLabel } from "@/lib/sequence";
import { Alert, Badge, Button, cx, EmptyState, selectClass, SkeletonRows, Spinner, surface } from "./ui";

const PAGE_SIZE = 100;

const FILE_STATUS: Record<FileProgress["status"], { label: string; tone: "neutral" | "info" | "warning" | "success" }> = {
  not_started: { label: "NOT STARTED", tone: "neutral" },
  in_progress: { label: "IN PROGRESS", tone: "warning" },
  ready: { label: "READY", tone: "info" },
  sending: { label: "SENDING", tone: "info" },
  completed: { label: "COMPLETED", tone: "success" },
};

/** The lead files an outreach email is responsible for, and each file's leads. */
export function AssignedLeads({
  data,
  now,
  onImport,
  onChanged,
}: {
  data: AccountOutreach;
  now: number;
  onImport: () => void;
  onChanged: () => void;
}) {
  const [fileId, setFileId] = useState<string | null>(null);
  const file = data.files.find((f) => f.id === fileId);
  if (file) return <FileLeads accountId={data.account.id} accountEmail={data.account.email} file={file} now={now} onBack={() => setFileId(null)} onChanged={onChanged} />;

  const totalLeads = data.files.reduce((total, f) => total + f.total, 0);
  return (
    <section className={cx(surface, "overflow-hidden")}>
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-100 px-5 py-4">
        <div>
          <h3 className="text-base font-semibold text-zinc-900">Assigned lead files</h3>
          <p className="mt-0.5 text-sm text-zinc-500">
            {data.account.email} is responsible for {formatNumber(data.files.length)} lead file{data.files.length === 1 ? "" : "s"} · {formatNumber(totalLeads)} leads.
          </p>
        </div>
        <Button onClick={onImport}>Import or assign a file</Button>
      </header>
      {data.files.length === 0 ? (
        <EmptyState
          icon={<FileSpreadsheet />}
          title="No lead files assigned"
          description="Assign a lead file to this outreach email to start its sequence."
          action={<Button onClick={onImport}>Import or assign a file</Button>}
        />
      ) : (
        <div className="overflow-auto">
          <table className="w-full min-w-220 text-left text-sm">
            <thead className="bg-zinc-50/80 text-xs font-medium tracking-wide text-zinc-500 uppercase">
              <tr>
                <th className="px-5 py-3 font-medium">Lead file</th>
                <th className="px-4 py-3 font-medium">Area</th>
                <th className="px-4 py-3 text-right font-medium">Leads</th>
                <th className="px-4 py-3 font-medium">Assigned</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 text-right font-medium">Contacted</th>
                <th className="px-4 py-3 text-right font-medium">Remaining</th>
                <th className="px-4 py-3 font-medium">Stage</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {data.files.map((f) => (
                <tr key={f.id} onClick={() => setFileId(f.id)} className="cursor-pointer transition-colors duration-150 hover:bg-zinc-50/70">
                  <td className="max-w-64 px-5 py-3">
                    <p className="truncate font-medium text-zinc-900">{f.fileName}</p>
                    <p className="text-xs text-zinc-500">Uploaded {formatDate(f.uploadedAt)}</p>
                  </td>
                  <td className="px-4 py-3 text-zinc-700">
                    {f.area ?? "—"}
                    {f.region && <p className="text-xs text-zinc-500">{f.region}</p>}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-zinc-700">{formatNumber(f.total)}</td>
                  <td className="px-4 py-3 text-zinc-600">{f.assignedAt ? formatDate(f.assignedAt) : "—"}</td>
                  <td className="px-4 py-3">
                    <Badge tone={FILE_STATUS[f.status].tone}>{FILE_STATUS[f.status].label}</Badge>
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-zinc-700">{formatNumber(f.contacted)}</td>
                  <td className="px-4 py-3 text-right tabular-nums text-zinc-700">{formatNumber(f.remaining)}</td>
                  <td className="px-4 py-3">
                    <p className="text-zinc-800">{f.currentStep ? stepLabel(f.currentStep) : "Not started"}</p>
                    <p className="text-xs text-zinc-500">
                      {f.ready > 0 ? `${formatNumber(f.ready)} ready for a follow-up` : f.nextStep && f.nextDueAt ? `${stepLabel(f.nextStep)} in ${formatCountdown(f.nextDueAt, now)}` : ""}
                    </p>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <Button size="sm" variant="ghost">
                      View leads
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function FileLeads({
  accountId,
  accountEmail,
  file,
  now,
  onBack,
  onChanged,
}: {
  accountId: string;
  accountEmail: string;
  file: FileProgress;
  now: number;
  onBack: () => void;
  onChanged: () => void;
}) {
  const [page, setPage] = useState(1);
  const [state, setState] = useState<"failed" | null>(null);
  const [data, setData] = useState<OutreachFilePage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const loading = !error && (data?.page !== page || data.file.id !== file.id);

  useEffect(() => {
    let cancelled = false;
    api.outreach
      .file(accountId, file.id, page, PAGE_SIZE, state ?? undefined)
      .then((next) => {
        if (cancelled) return;
        setData(next);
        setError(null);
      })
      .catch((err) => !cancelled && setError(errorText(err)));
    return () => {
      cancelled = true;
    };
  }, [accountId, file.id, page, state, version]);

  async function setFollowups(row: number, value: string) {
    try {
      await api.contacts.setRowStatus(file.id, row, value === "active" ? "pending" : (value as "replied" | "unsubscribed"));
      setVersion((v) => v + 1);
      onChanged();
    } catch (err) {
      setError(errorText(err));
    }
  }

  const summary = data?.file ?? file;
  return (
    <section className={cx(surface, "overflow-hidden")}>
      <header className="border-b border-zinc-100 px-5 py-4">
        <button
          type="button"
          onClick={onBack}
          className="group -ml-2 mb-2 inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-zinc-500 transition-colors duration-150 hover:bg-zinc-100/80 hover:text-zinc-800"
        >
          <ArrowLeft className="size-3.5 transition-transform duration-200 ease-out-soft group-hover:-translate-x-0.5" /> All assigned files
        </button>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <h3 className="text-base font-semibold text-zinc-900">{summary.fileName}</h3>
          <Badge tone={FILE_STATUS[summary.status].tone}>{FILE_STATUS[summary.status].label}</Badge>
        </div>
        <p className="mt-1 text-sm text-zinc-500">
          Assigned to {accountEmail} · {formatNumber(summary.total)} leads · {formatNumber(summary.contacted)} contacted · {formatNumber(summary.remaining)} not yet emailed · {formatNumber(summary.completed)} completed
          {summary.area ? ` · ${summary.area}${summary.region ? `, ${summary.region}` : ""}` : ""}
        </p>
      </header>
      {error && (
        <div className="px-5 pt-4">
          <Alert tone="danger">{error}</Alert>
        </div>
      )}
      <div className="flex items-center gap-2 border-b border-zinc-100 px-5 py-3">
        <label htmlFor="assigned-leads-state" className="text-sm text-zinc-600">
          Show
        </label>
        <select
          id="assigned-leads-state"
          value={state ?? ""}
          onChange={(event) => {
            setState(event.target.value === "failed" ? "failed" : null);
            setPage(1);
          }}
          className={cx(selectClass, "py-1.5 text-sm")}
        >
          <option value="">All leads</option>
          <option value="failed">Failed leads</option>
        </select>
      </div>
      <div className="relative max-h-160 overflow-auto">
        {loading && (
          <div className="absolute inset-0 z-20 flex items-start justify-center bg-white/65 pt-16 backdrop-blur-[1px]">
            <Spinner className="size-5 text-indigo-600" />
          </div>
        )}
        <table className="w-full min-w-240 text-left text-sm">
          <thead className="sticky top-0 z-10 bg-zinc-50/95 text-xs font-medium tracking-wide text-zinc-500 uppercase backdrop-blur">
            <tr>
              <th className="w-12 px-3 py-2 font-medium">#</th>
              <th className="px-3 py-2 font-medium">Lead</th>
              <th className="px-3 py-2 font-medium">Campaign status</th>
              {CAMPAIGN_STEPS.map((step) => (
                <th key={step} className="px-2.5 py-2 font-medium whitespace-nowrap">
                  {step === "initial" ? "Initial" : `FU ${step.slice(-1)}`}
                </th>
              ))}
              <th className="px-3 py-2 font-medium whitespace-nowrap">Next due</th>
              <th className="px-3 py-2 font-medium">Follow-ups</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {!data && !error && <SkeletonRows rows={8} columns={11} />}
            {(data?.file.id === file.id ? data.rows : []).map((row) => (
              <tr key={row.row} className="transition-colors duration-150 hover:bg-zinc-50/70">
                <td className="px-3 py-2 tabular-nums text-zinc-400">{row.row}</td>
                <td className="max-w-52 px-3 py-2">
                  <p className="truncate text-zinc-900" title={row.businessName}>
                    {row.businessName || <span className="text-zinc-300">—</span>}
                  </p>
                  <p className="truncate text-xs text-zinc-500" title={row.email}>
                    {row.email || "—"}
                  </p>
                </td>
                <td className="max-w-48 px-3 py-2">
                  <Badge tone={LEAD_STATE_TONE[row.progress.state]} title={row.progress.note ?? undefined}>
                    {row.progress.label}
                  </Badge>
                  {row.progress.note && ["skipped", "failed"].includes(row.progress.state) && (
                    <p className="mt-0.5 truncate text-xs text-zinc-500" title={row.progress.note}>
                      {row.progress.note}
                    </p>
                  )}
                </td>
                {CAMPAIGN_STEPS.map((step) => (
                  <td key={step} className="px-2.5 py-2 text-xs whitespace-nowrap">
                    <StepCell row={row} step={step} now={now} />
                  </td>
                ))}
                <td className="px-3 py-2 text-xs whitespace-nowrap text-zinc-600">
                  {row.progress.dueAt && ["waiting", "ready", "failed"].includes(row.progress.state) ? formatDateTime(row.progress.dueAt) : "—"}
                </td>
                <td className="px-3 py-2">
                  <select
                    value={row.status === "replied" || row.status === "unsubscribed" ? row.status : "active"}
                    onChange={(e) => void setFollowups(row.row, e.target.value)}
                    disabled={!row.valid}
                    className={cx(selectClass, "py-1 text-xs")}
                    aria-label={`Follow-ups for ${row.email}`}
                  >
                    <option value="active">Active</option>
                    <option value="replied">Replied</option>
                    <option value="unsubscribed">Unsubscribed</option>
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 px-5 py-3 text-sm text-zinc-600">
        <span>
          Showing {formatNumber(data?.matching ? (page - 1) * PAGE_SIZE + 1 : 0)}–{formatNumber(Math.min(page * PAGE_SIZE, data?.matching ?? 0))} of {formatNumber(data?.matching ?? 0)} {state ? "failed leads" : "leads"} · Replied and unsubscribed leads get no more emails.
        </span>
        <div className="flex items-center gap-2">
          <Button size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            ← Prev
          </Button>
          <span className="text-xs">
            Page {page} of {data?.totalPages ?? 1}
          </span>
          <Button size="sm" disabled={page >= (data?.totalPages ?? 1)} onClick={() => setPage(page + 1)}>
            Next →
          </Button>
        </div>
      </div>
    </section>
  );
}

function StepCell({ row, step, now }: { row: OutreachFilePage["rows"][number]; step: CampaignStep; now: number }) {
  const record = row.steps?.[step];
  const progress = row.progress;
  if (record?.status === "sent") {
    return (
      <span className="font-medium text-emerald-700" title={record.sentAt ? `Sent ${formatDateTime(record.sentAt)}` : "Sent"}>
        SENT{record.sentAt ? ` ${formatDate(record.sentAt)}` : ""}
      </span>
    );
  }
  if (progress.nextStep === step) {
    if (progress.state === "failed") return <span className="font-medium text-red-600" title={progress.note ?? undefined}>FAILED</span>;
    if (progress.state === "sending") return <span className="font-medium text-indigo-700">SENDING</span>;
    if (progress.state === "ready") return <span className="font-medium text-indigo-700">READY</span>;
    if (progress.state === "waiting" && progress.dueAt) {
      return (
        <span className="font-medium text-amber-700" title={`Ready in ${formatCountdown(progress.dueAt, now)} (${formatDateTime(progress.dueAt)})`}>
          WAITING
        </span>
      );
    }
  }
  return <span className="text-zinc-300">—</span>;
}
