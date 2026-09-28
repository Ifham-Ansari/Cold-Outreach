"use client";

import { useEffect, useRef, useState } from "react";
import { Search, Trash2 } from "lucide-react";
import { api, errorText, LEAD_FILTER_STAGES, type ContactRow, type ContactsPage, type LeadFilterStage, type ListSummary } from "@/lib/api";
import { formatDateTime, formatNumber } from "@/lib/format";
import { EMPTY_RANGE, parseRange, toRangeInput, type RangeInput } from "@/lib/range";
import { Alert, Badge, Button, cx, EmptyState, Input, selectClass, SkeletonRows, Spinner, useNotifications } from "./ui";

const PAGE_SIZE = 100;
const SEARCH_DELAY_MS = 300;

export const STAGE_LABELS: Record<LeadFilterStage, string> = {
  not_sent: "Not sent",
  sent: "Sent",
  followup_1: "Follow-up 1",
  followup_2: "Follow-up 2",
  followup_3: "Follow-up 3",
  followup_4: "Follow-up 4",
  followup_5: "Follow-up 5",
  failed: "Failed",
};

/**
 * One lead file's leads, 100 per page, with search, a status filter, and row
 * selection for the rows to send to. Used on the Import Leads and Campaigns pages.
 */
export function LeadsBrowser({
  list,
  rangeInput,
  onRangeChange,
  refreshKey,
  onListLoaded,
  canDelete = false,
}: {
  list: ListSummary;
  rangeInput: RangeInput;
  onRangeChange: (range: RangeInput) => void;
  refreshKey: number;
  /** Called with the file's latest summary whenever a page loads or a row is deleted. */
  onListLoaded: (list: ListSummary) => void;
  /** Shows a delete button on each row. */
  canDelete?: boolean;
}) {
  const { confirm, toast } = useNotifications();
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ContactsPage | null>(null);
  /** The page, search and status `data` was loaded for. */
  const [dataKey, setDataKey] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  /** The search the table shows, updated shortly after typing stops. */
  const [searchQuery, setSearchQuery] = useState("");
  const [status, setStatus] = useState<LeadFilterStage | null>(null);
  /** Bumped to reload the page, e.g. after a row is deleted. */
  const [version, setVersion] = useState(0);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<number | null>(null);

  const listId = list.id;
  const total = list.total;
  const { range, error: rangeError } = parseRange(rangeInput, total);
  const requestKey = JSON.stringify([listId, page, searchQuery, status]);
  const loading = !error && dataKey !== requestKey;
  const filtered = Boolean(searchQuery || status);

  useEffect(() => {
    let cancelled = false;
    const key = JSON.stringify([listId, page, searchQuery, status]);
    api.contacts
      .page(listId, page, PAGE_SIZE, { search: searchQuery, status })
      .then((result) => {
        if (cancelled) return;
        setData(result);
        setDataKey(key);
        setError(null);
        // Fewer pages than before, e.g. after filtering: show the last one.
        if (result.page !== page) setPage(result.page);
        onListLoaded(result.list);
      })
      .catch((err) => !cancelled && setError(errorText(err)));
    return () => {
      cancelled = true;
    };
    // onListLoaded only reports back to the parent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listId, page, searchQuery, status, refreshKey, version]);

  function changeSearch(value: string) {
    setSearch(value);
    clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => {
      setSearchQuery(value.trim());
      setPage(1);
    }, SEARCH_DELAY_MS);
  }

  function changeStatus(value: LeadFilterStage | null) {
    setStatus(value);
    setPage(1);
  }

  function clearFilters() {
    clearTimeout(searchTimer.current);
    setSearch("");
    setSearchQuery("");
    setStatus(null);
    setPage(1);
  }

  /** Removes one lead from the file and the database, e.g. an address that turned out to be wrong. */
  async function deleteRow(contact: ContactRow) {
    const confirmed = await confirm({
      title: `Delete row ${contact.row}?`,
      description: (
        <>
          <p>
            <span className="font-medium text-zinc-800">{contact.businessName || "This lead"}</span>
            {contact.email ? ` · ${contact.email}` : ""} will be removed from the database, with its send history. It won’t get any more emails,
            including follow-ups.
          </p>
          <p className="mt-2">The other rows keep their row numbers.</p>
        </>
      ),
      confirmLabel: "Delete row",
      tone: "danger",
    });
    if (!confirmed) return;
    try {
      onListLoaded(await api.contacts.removeRow(listId, contact.row));
      setVersion((v) => v + 1);
      toast(`Row ${contact.row} was deleted.`, "success");
    } catch (err) {
      setError(errorText(err));
    }
  }

  function selectRange(from: number, to: number) {
    onRangeChange(toRangeInput({ from, to }));
    setAnchor(null);
    // Pages follow row numbers only while nothing is filtered.
    if (!filtered) setPage(Math.ceil(from / PAGE_SIZE));
  }

  /** First click marks the start row, second click the end row. Shift-click extends. */
  function clickRow(row: number, shiftKey: boolean) {
    const start = anchor ?? (shiftKey ? range?.from : undefined);
    if (start !== undefined) {
      onRangeChange(toRangeInput({ from: Math.min(start, row), to: Math.max(start, row) }));
      setAnchor(null);
    } else {
      onRangeChange(toRangeInput({ from: row, to: row }));
      setAnchor(row);
    }
  }

  const shown = data?.list.id === listId ? data.rows : [];
  const matching = data?.list.id === listId ? data.matching : 0;
  const shownFrom = matching ? (page - 1) * PAGE_SIZE + 1 : 0;
  const shownTo = Math.min(page * PAGE_SIZE, matching);
  const batchSize = range ? range.to - range.from + 1 : PAGE_SIZE;

  return (
    <div className="space-y-4">
      {error && <Alert tone="danger">{error}</Alert>}
      <RangeControls
        rangeInput={rangeInput}
        onRangeChange={(r) => {
          onRangeChange(r);
          setAnchor(null);
        }}
        count={range ? batchSize : null}
        error={rangeError}
        onThisPage={!filtered && shown.length ? () => selectRange(shown[0].row, shown[shown.length - 1].row) : undefined}
        onNextBatch={
          range
            ? range.to < total
              ? () => selectRange(range.to + 1, Math.min(total, range.to + batchSize))
              : undefined
            : () => selectRange(1, Math.min(total, PAGE_SIZE))
        }
        nextLabel={range ? `Next ${formatNumber(batchSize)} rows` : `First ${Math.min(total, PAGE_SIZE)} rows`}
      />
      <p className="text-xs leading-5 text-zinc-500">
        {anchor !== null
          ? `Start set to row ${anchor}. Now click the last row you want to email.`
          : "Tip: click a row to set the start, then click another row (on any page) to set the end."}
      </p>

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
        <select
          value={status ?? ""}
          onChange={(e) => changeStatus((e.target.value || null) as LeadFilterStage | null)}
          className={selectClass}
          aria-label="Filter by status"
        >
          <option value="">All statuses{data ? ` (${formatNumber(data.counts.all)})` : ""}</option>
          {LEAD_FILTER_STAGES.map((stage) => (
            <option key={stage} value={stage}>
              {STAGE_LABELS[stage]}
              {data ? ` (${formatNumber(data.counts[stage])})` : ""}
            </option>
          ))}
        </select>
        {(search || status) && (
          <Button size="sm" variant="ghost" onClick={clearFilters}>
            Clear
          </Button>
        )}
      </div>

      <ContactsTable
        rows={shown}
        loading={loading}
        range={range}
        anchor={anchor}
        filtered={filtered}
        onRowClick={clickRow}
        onDelete={canDelete ? deleteRow : undefined}
      />

      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-zinc-600">
        <span>
          Showing {formatNumber(shownFrom)}–{formatNumber(shownTo)} of {formatNumber(matching)} {filtered ? "matching leads" : "leads"}
        </span>
        <div className="flex items-center gap-2">
          <Button size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            ← Prev
          </Button>
          <select
            value={page}
            onChange={(e) => setPage(Number(e.target.value))}
            className={cx(selectClass, "py-1.5 text-xs")}
            aria-label="Page"
          >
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
    </div>
  );
}

function RangeControls({
  rangeInput,
  onRangeChange,
  count,
  error,
  onThisPage,
  onNextBatch,
  nextLabel,
}: {
  rangeInput: RangeInput;
  onRangeChange: (range: RangeInput) => void;
  count: number | null;
  error: string | null;
  /** Missing while the table is filtered, since a page of results isn't a run of rows. */
  onThisPage?: () => void;
  onNextBatch?: () => void;
  nextLabel: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-zinc-200/70 bg-zinc-50/70 px-3.5 py-3">
      <span className="text-sm font-medium text-zinc-700">Send to rows</span>
      <Input
        type="number"
        min={1}
        placeholder="From"
        value={rangeInput.from}
        onChange={(e) => onRangeChange({ ...rangeInput, from: e.target.value })}
        className="w-24"
        aria-label="From row"
      />
      <span className="text-sm text-zinc-500">to</span>
      <Input
        type="number"
        min={1}
        placeholder="To"
        value={rangeInput.to}
        onChange={(e) => onRangeChange({ ...rangeInput, to: e.target.value })}
        className="w-24"
        aria-label="To row"
      />
      {count !== null && <Badge tone="info">{formatNumber(count)} rows selected</Badge>}
      {error && <span className="text-sm text-red-600">{error}</span>}
      <div className="ml-auto flex flex-wrap gap-2">
        <Button size="sm" onClick={onThisPage} disabled={!onThisPage} title={onThisPage ? undefined : "Clear the search and filter to select rows by page."}>
          Select this page
        </Button>
        <Button size="sm" onClick={onNextBatch} disabled={!onNextBatch}>
          {nextLabel}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => onRangeChange(EMPTY_RANGE)}>
          Clear
        </Button>
      </div>
    </div>
  );
}

function ContactsTable({
  rows,
  loading,
  range,
  anchor,
  filtered,
  onRowClick,
  onDelete,
}: {
  rows: ContactRow[];
  loading: boolean;
  range: { from: number; to: number } | null;
  anchor: number | null;
  filtered: boolean;
  onRowClick: (row: number, shiftKey: boolean) => void;
  /** Adds a delete button to each row. */
  onDelete?: (contact: ContactRow) => void;
}) {
  const columns = onDelete ? 6 : 5;
  return (
    <div className="relative max-h-140 overflow-auto rounded-xl border border-zinc-200">
      {loading && rows.length > 0 && (
        <div className="absolute inset-0 z-20 flex items-start justify-center bg-white/65 pt-16 backdrop-blur-[1px]">
          <Spinner className="size-5 text-indigo-600" />
        </div>
      )}
      <table className="w-full min-w-160 text-left text-sm">
        <thead className="sticky top-0 z-10 bg-zinc-50/95 text-xs font-medium tracking-wide text-zinc-500 uppercase backdrop-blur">
          <tr>
            <th className="w-16 px-3 py-3 font-medium">#</th>
            <th className="px-3 py-3 font-medium">Business name</th>
            <th className="px-3 py-3 font-medium">Location</th>
            <th className="px-3 py-3 font-medium">Email</th>
            <th className="w-36 px-3 py-3 font-medium">Status</th>
            {onDelete && (
              <th className="w-12 px-2 py-2">
                <span className="sr-only">Delete</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100">
          {rows.map((contact) => {
            const inRange = range !== null && contact.row >= range.from && contact.row <= range.to;
            return (
              <tr
                key={contact.row}
                onClick={(e) => onRowClick(contact.row, e.shiftKey)}
                className={cx(
                  "cursor-pointer transition-colors duration-150 select-none",
                  inRange ? "bg-indigo-50/80 hover:bg-indigo-100/70" : "hover:bg-zinc-50/70",
                  anchor === contact.row && "outline-2 -outline-offset-2 outline-indigo-500",
                )}
              >
                <td className={cx("px-3 py-2.5 tabular-nums", inRange ? "font-semibold text-indigo-700" : "text-zinc-400")}>
                  {contact.row}
                </td>
                <td className="max-w-64 truncate px-3 py-2.5 text-zinc-900" title={contact.businessName}>
                  {contact.businessName || <span className="text-zinc-300">—</span>}
                </td>
                <td className="max-w-56 truncate px-3 py-2.5 text-zinc-600" title={contact.location}>
                  {contact.location || <span className="text-zinc-300">—</span>}
                </td>
                <td className={cx("max-w-64 truncate px-3 py-2.5", contact.valid ? "text-zinc-700" : "text-amber-700")} title={contact.email}>
                  {contact.email || <span className="text-zinc-300">—</span>}
                </td>
                <td className="px-3 py-2.5">
                  <StatusBadge contact={contact} />
                </td>
                {onDelete && (
                  <td className="px-2 py-1 text-right">
                    <button
                      type="button"
                      onClick={(e) => {
                        // The row itself selects a range when clicked.
                        e.stopPropagation();
                        onDelete(contact);
                      }}
                      className="rounded-md p-1.5 text-zinc-400 transition-colors duration-150 hover:bg-red-50 hover:text-red-600"
                      title={`Delete row ${contact.row}`}
                      aria-label={`Delete row ${contact.row}`}
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </td>
                )}
              </tr>
            );
          })}
          {rows.length === 0 && loading && <SkeletonRows rows={8} columns={columns} />}
          {rows.length === 0 && !loading && (
            <tr>
              <td colSpan={columns} className="p-0">
                <EmptyState
                  icon={<Search />}
                  title={filtered ? "No matching leads" : "No rows on this page"}
                  description={filtered ? "No leads match this search and status." : "Try another page of this lead file."}
                />
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function StatusBadge({ contact }: { contact: ContactRow }) {
  // Won, lost and out of campaign: the lead gets no more emails.
  if (contact.outcome === "won") return <Badge tone="success" title="Out of the campaign: no more emails">Won</Badge>;
  if (contact.outcome === "lost") return <Badge title="Out of the campaign: no more emails">Lost</Badge>;
  if (contact.outcome === "not_interested") return <Badge tone="danger" title="Out of the campaign: no more emails">Not interested</Badge>;
  if (contact.outcome === "out_of_campaign") return <Badge tone="danger">Out from campaign</Badge>;
  if (!contact.valid) return <Badge tone="warning">Invalid email</Badge>;
  if (contact.status === "sent") {
    const followup = contact.currentStage?.startsWith("followup_") ? `Follow-up ${contact.currentStage.at(-1)} sent` : null;
    return (
      <Badge tone="success" title={contact.lastAttemptAt ? `Last sent ${formatDateTime(contact.lastAttemptAt)}` : undefined}>
        {followup ?? "Sent"}
      </Badge>
    );
  }
  if (contact.status === "completed") return <Badge tone="success">Completed</Badge>;
  if (contact.status === "failed") {
    return (
      <Badge tone="danger" title={contact.error ?? undefined}>
        Failed
      </Badge>
    );
  }
  if (contact.status === "replied") return <Badge tone="info">Replied</Badge>;
  if (contact.status === "unsubscribed") return <Badge tone="danger">Unsubscribed</Badge>;
  if (contact.status.startsWith("followup_")) return <Badge tone="info">Follow-up {contact.status.at(-1)}</Badge>;
  return <Badge>Not sent</Badge>;
}
