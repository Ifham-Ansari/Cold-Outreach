"use client";

import { useEffect, useRef, useState } from "react";
import { BookUser, Search, SearchX } from "lucide-react";
import {
  api,
  errorText,
  LEAD_OUTCOMES,
  LEAD_FILTER_STAGES,
  type Account,
  type LeadListRow,
  type LeadOutcome,
  type LeadsFilter,
  type LeadsPage as LeadsResult,
  type LeadFilterStage,
  type ListSummary,
} from "@/lib/api";
import { formatDateTime, formatNumber, senderLabel } from "@/lib/format";
import { STAGE_LABELS } from "./leads-browser";
import { Alert, Badge, Button, Card, cx, EmptyState, Input, PageHeader, selectClass, SkeletonRows, Spinner, useNotifications } from "./ui";

const PAGE_SIZE = 100;
const SEARCH_DELAY_MS = 300;

const OUTCOME_LABELS: Record<LeadOutcome, string> = {
  conversation: "Conversation",
  won: "Won",
  lost: "Lost",
  not_interested: "Not interested",
  out_of_campaign: "Out from campaign",
};
/** These take the lead out of the campaign: no emails at all. */
const OUT_OF_CAMPAIGN: LeadOutcome[] = ["won", "lost", "not_interested", "out_of_campaign"];
const OUTCOME_STYLES: Record<LeadOutcome, string> = {
  conversation: "border-amber-200 bg-amber-50 text-amber-800",
  won: "border-emerald-200 bg-emerald-50 text-emerald-800",
  lost: "border-zinc-300 bg-zinc-100 text-zinc-700",
  not_interested: "border-rose-200 bg-rose-50 text-rose-700",
  out_of_campaign: "border-red-200 bg-red-50 text-red-700",
};
/** The compact selects inside table cells, which carry their own tone. */
const cellSelectClass =
  "select-field w-full rounded-lg border py-1.5 pr-6 pl-2 text-xs font-medium transition-[border-color,box-shadow] duration-150 focus:outline-none focus:ring-2 focus:ring-indigo-500/15 disabled:cursor-not-allowed disabled:opacity-60";

type OutcomeFilter = LeadOutcome | "none" | null;

/** Every lead of every lead file, with search, filters, and how each one turned out. */
export function LeadsPage({ onImport }: { onImport: () => void }) {
  const { toast } = useNotifications();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [files, setFiles] = useState<ListSummary[]>([]);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  /** The search the table shows, updated shortly after typing stops. */
  const [searchQuery, setSearchQuery] = useState("");
  const [outcome, setOutcome] = useState<OutcomeFilter>(null);
  const [replied, setReplied] = useState<"" | "yes" | "no">("");
  const [stage, setStage] = useState<LeadFilterStage | null>(null);
  /** A sender id, `none` for files without one, or empty for every sender. */
  const [senderId, setSenderId] = useState("");
  const [listId, setListId] = useState("");
  /** Bumped to reload the page, e.g. after an outcome is saved. */
  const [version, setVersion] = useState(0);
  const [data, setData] = useState<LeadsResult | null>(null);
  const [dataKey, setDataKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const filter: LeadsFilter = {
    search: searchQuery,
    outcome: outcome ?? undefined,
    replied: replied || undefined,
    stage: stage ?? undefined,
    senderId: senderId || undefined,
    listId: listId || undefined,
  };
  const requestKey = JSON.stringify([page, filter]);
  const loading = !error && dataKey !== requestKey;
  const filtered = Boolean(searchQuery || outcome || replied || stage || senderId || listId);

  useEffect(() => {
    Promise.all([api.accounts.list(), api.contacts.list()])
      .then(([accountList, summaries]) => {
        setAccounts(accountList);
        setFiles(summaries);
      })
      .catch((err) => setError(errorText(err)));
  }, []);

  useEffect(() => {
    let cancelled = false;
    const [requestedPage, requestedFilter] = JSON.parse(requestKey) as [number, LeadsFilter];
    api.leads
      .list(requestedPage, PAGE_SIZE, requestedFilter)
      .then((result) => {
        if (cancelled) return;
        setData(result);
        setDataKey(requestKey);
        setError(null);
        // Fewer pages than before, e.g. after filtering: show the last one.
        if (result.page !== requestedPage) setPage(result.page);
      })
      .catch((err) => !cancelled && setError(errorText(err)));
    return () => {
      cancelled = true;
    };
  }, [requestKey, version]);

  function changeSearch(value: string) {
    setSearch(value);
    clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => {
      setSearchQuery(value.trim());
      setPage(1);
    }, SEARCH_DELAY_MS);
  }

  /** Applies a filter and goes back to the first page. */
  function filterBy(apply: () => void) {
    apply();
    setPage(1);
  }

  function clearFilters() {
    clearTimeout(searchTimer.current);
    setSearch("");
    setSearchQuery("");
    setOutcome(null);
    setReplied("");
    setStage(null);
    setSenderId("");
    setListId("");
    setPage(1);
  }

  /** Saves one change to a lead, showing it right away; the page reloads after saving so counts and filters stay right. */
  async function saveLead(lead: LeadListRow, patch: Partial<LeadListRow>, save: () => Promise<unknown>, message: string) {
    setSaving(`${lead.listId}:${lead.row}`);
    setData((current) => current && { ...current, rows: current.rows.map((r) => (r.listId === lead.listId && r.row === lead.row ? { ...r, ...patch } : r)) });
    try {
      await save();
      toast(message, "success");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(null);
      setVersion((v) => v + 1);
    }
  }

  function changeReplied(lead: LeadListRow, next: boolean) {
    const name = lead.businessName || lead.email || `row ${lead.row}`;
    return saveLead(
      lead,
      { replied: next },
      () => api.leads.setReplied(lead.listId, lead.row, next),
      next ? `${name} marked Replied. No more follow-ups go to this lead.` : `${name} is no longer marked Replied.`,
    );
  }

  function changeOutcome(lead: LeadListRow, next: LeadOutcome | null) {
    const name = lead.businessName || lead.email || `row ${lead.row}`;
    const message =
      next && OUT_OF_CAMPAIGN.includes(next)
        ? `${name}: ${OUTCOME_LABELS[next]}. It is out of the campaign and gets no more emails or follow-ups.`
        : next === "conversation"
          ? `${name}: Conversation. Marked Replied too, so no more follow-ups go to this lead.`
          : `Outcome cleared for ${name}.`;
    return saveLead(
      lead,
      { outcome: next, ...(next === "conversation" && lead.status !== "unsubscribed" ? { replied: true } : {}) },
      () => api.leads.setOutcome(lead.listId, lead.row, next),
      message,
    );
  }

  const senderName = (id: string | null) => {
    if (!id) return null;
    const account = accounts.find((a) => a.id === id);
    return account ? senderLabel(account) : "Removed sender";
  };
  const rows = data?.rows ?? [];
  const matching = data?.matching ?? 0;
  const shownFrom = matching ? (page - 1) * PAGE_SIZE + 1 : 0;
  const shownTo = Math.min(page * PAGE_SIZE, matching);
  const chips: { value: OutcomeFilter; label: string; count: number | undefined }[] = [
    { value: null, label: "All leads", count: data?.counts.all },
    ...LEAD_OUTCOMES.map((value) => ({ value, label: OUTCOME_LABELS[value], count: data?.counts[value] })),
    { value: "none", label: "No outcome", count: data?.counts.none },
  ];

  return (
    <div className="animate-fade-up space-y-6">
      <PageHeader
        eyebrow="Pipeline"
        title="Leads"
        description="Every lead from every lead file. Mark a lead Replied and it gets no more follow-ups. Then set its outcome: Won, Lost or Out from campaign take the lead out of the campaign completely (no initial email and no follow-ups); Conversation also marks it Replied. Choose “—” to clear either one."
      />

      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by outcome">
        {chips.map((chip) => {
          const active = outcome === chip.value;
          return (
            <button
              key={chip.value ?? "all"}
              type="button"
              onClick={() => filterBy(() => setOutcome(chip.value))}
              aria-pressed={active}
              className={cx(
                "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium shadow-xs",
                "transition-[background-color,border-color,color,box-shadow] duration-150 ease-out-soft",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40",
                active
                  ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                  : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-900",
              )}
            >
              {chip.label}
              {chip.count !== undefined && (
                <span className={cx("rounded-full px-1.5 py-0.5 text-xs tabular-nums", active ? "bg-indigo-100 text-indigo-700" : "bg-zinc-100 text-zinc-500")}>
                  {formatNumber(chip.count)}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <Card bodyClassName="space-y-4 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-56 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-zinc-400" aria-hidden />
            <Input
              type="search"
              value={search}
              onChange={(e) => changeSearch(e.target.value)}
              placeholder="Search by name or email"
              className="w-full pl-9"
              aria-label="Search leads by name or email"
            />
          </div>
          <select value={replied} onChange={(e) => filterBy(() => setReplied(e.target.value as "" | "yes" | "no"))} className={selectClass} aria-label="Filter by replied">
            <option value="">Replied or not</option>
            <option value="yes">Replied{data ? ` (${formatNumber(data.repliedCounts.yes)})` : ""}</option>
            <option value="no">Not replied{data ? ` (${formatNumber(data.repliedCounts.no)})` : ""}</option>
          </select>
          <select value={stage ?? ""} onChange={(e) => filterBy(() => setStage((e.target.value || null) as LeadFilterStage | null))} className={selectClass} aria-label="Filter by sequence status">
            <option value="">Any status</option>
            {LEAD_FILTER_STAGES.map((value) => (
              <option key={value} value={value}>
                {STAGE_LABELS[value]}
              </option>
            ))}
          </select>
          <select value={senderId} onChange={(e) => filterBy(() => setSenderId(e.target.value))} className={cx(selectClass, "max-w-64")} aria-label="Filter by sender">
            <option value="">All senders</option>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {senderLabel(account)}
              </option>
            ))}
            <option value="none">No sender</option>
          </select>
          <select value={listId} onChange={(e) => filterBy(() => setListId(e.target.value))} className={cx(selectClass, "max-w-64")} aria-label="Filter by lead file">
            <option value="">All files</option>
            {files.map((file) => (
              <option key={file.id} value={file.id}>
                {file.fileName}
              </option>
            ))}
          </select>
          {filtered && (
            <Button size="sm" variant="ghost" onClick={clearFilters}>
              Clear
            </Button>
          )}
        </div>

        {error && <Alert tone="danger">{error}</Alert>}

        <div className="relative max-h-160 overflow-auto rounded-xl border border-zinc-200">
          {loading && data && (
            <div className="absolute inset-0 z-20 flex items-start justify-center bg-white/65 pt-16 backdrop-blur-[1px]">
              <Spinner className="size-5 text-indigo-600" />
            </div>
          )}
          <table className="w-full min-w-250 text-left text-sm">
            <thead className="sticky top-0 z-10 bg-zinc-50/95 text-xs font-medium tracking-wide text-zinc-500 uppercase backdrop-blur">
              <tr className="border-b border-zinc-200/70">
                <th className="px-3 py-3 font-medium">Lead</th>
                <th className="px-3 py-3 font-medium">Lead file</th>
                <th className="px-3 py-3 font-medium">Sender</th>
                <th className="w-40 px-3 py-3 font-medium">Status</th>
                <th className="w-32 min-w-32 px-3 py-3 font-medium">Last emailed</th>
                <th className="w-28 min-w-28 px-3 py-3 font-medium">Replied</th>
                <th className="w-44 min-w-44 px-3 py-3 font-medium">Outcome</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {rows.map((lead) => {
                const key = `${lead.listId}:${lead.row}`;
                const name = lead.businessName || lead.email || `Row ${lead.row}`;
                return (
                  <tr key={key} className="transition-colors duration-150 hover:bg-zinc-50/70">
                    <td className="max-w-56 px-3 py-2.5">
                      <p className="truncate font-medium text-zinc-900" title={lead.businessName}>
                        {lead.businessName || <span className="text-zinc-300">—</span>}
                      </p>
                      <p className={cx("truncate text-xs", lead.valid ? "text-zinc-500" : "text-amber-700")} title={lead.email}>
                        {lead.email || "No email"}
                      </p>
                    </td>
                    <td className="max-w-40 px-3 py-2.5">
                      <p className="truncate text-zinc-700" title={lead.fileName}>
                        {lead.fileName}
                      </p>
                      <p className="text-xs text-zinc-400">Row {lead.row}</p>
                    </td>
                    <td className="max-w-40 truncate px-3 py-2.5 text-zinc-700" title={senderName(lead.senderId) ?? undefined}>
                      {senderName(lead.senderId) ?? <span className="text-zinc-400">No sender</span>}
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap gap-1">
                        <Badge tone={lead.stage === "not_sent" ? "neutral" : "success"}>{STAGE_LABELS[lead.stage]}</Badge>
                        {!lead.valid && <Badge tone="warning">Invalid email</Badge>}
                        {lead.status === "unsubscribed" && <Badge tone="danger">Unsubscribed</Badge>}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-xs whitespace-nowrap text-zinc-600">{lead.lastSentAt ? formatDateTime(lead.lastSentAt) : <span className="text-zinc-300">—</span>}</td>
                    <td className="px-3 py-2.5">
                      <select
                        value={lead.replied ? "replied" : ""}
                        onChange={(e) => void changeReplied(lead, e.target.value === "replied")}
                        disabled={saving === key || lead.status === "unsubscribed"}
                        title={lead.status === "unsubscribed" ? "Unsubscribed leads stay unsubscribed." : undefined}
                        className={cx(cellSelectClass, lead.replied ? "border-indigo-200 bg-indigo-50 text-indigo-800" : "border-zinc-200 bg-white text-zinc-500 hover:border-zinc-300")}
                        aria-label={`Replied for ${name}`}
                      >
                        <option value="">—</option>
                        <option value="replied">Replied</option>
                      </select>
                    </td>
                    <td className="px-3 py-2.5">
                      <select
                        value={lead.outcome ?? ""}
                        onChange={(e) => void changeOutcome(lead, (e.target.value || null) as LeadOutcome | null)}
                        disabled={saving === key}
                        className={cx(cellSelectClass, lead.outcome ? OUTCOME_STYLES[lead.outcome] : "border-zinc-200 bg-white text-zinc-500 hover:border-zinc-300")}
                        aria-label={`Outcome for ${name}`}
                      >
                        <option value="">—</option>
                        {LEAD_OUTCOMES.map((value) => (
                          <option key={value} value={value}>
                            {OUTCOME_LABELS[value]}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                );
              })}
              {!data && !error && <SkeletonRows rows={8} columns={7} />}
              {data && rows.length === 0 && !loading && (
                <tr>
                  <td colSpan={7} className="p-0">
                    {filtered ? (
                      <EmptyState
                        icon={<SearchX />}
                        title="No matching leads"
                        description="No leads match this search and these filters."
                        action={
                          <Button size="sm" onClick={clearFilters}>
                            Clear filters
                          </Button>
                        }
                      />
                    ) : (
                      <EmptyState
                        icon={<BookUser />}
                        title="No leads yet"
                        description="Import an XLSX or CSV lead file to start tracking replies and outcomes."
                        action={
                          <Button size="sm" variant="primary" onClick={onImport}>
                            Import a lead file
                          </Button>
                        }
                      />
                    )}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-zinc-600">
          <span>
            Showing {formatNumber(shownFrom)}–{formatNumber(shownTo)} of {formatNumber(matching)} {filtered ? "matching leads" : "leads"}
          </span>
          <div className="flex items-center gap-2">
            <Button size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
              ← Prev
            </Button>
            <select value={page} onChange={(e) => setPage(Number(e.target.value))} className={cx(selectClass, "py-1.5 text-xs")} aria-label="Page">
              {Array.from({ length: data?.totalPages ?? 1 }, (_, i) => (
                <option key={i + 1} value={i + 1}>
                  Page {i + 1} of {data?.totalPages ?? 1}
                </option>
              ))}
            </select>
            <Button size="sm" disabled={page >= (data?.totalPages ?? 1)} onClick={() => setPage(page + 1)}>
              Next →
            </Button>
          </div>
        </div>
      </Card>
    </div>
  );
}
