"use client";

import { useEffect, useRef, useState } from "react";
import { api, errorText, type ContactRow, type ContactsPage, type ListSummary } from "@/lib/api";
import { formatBytes, formatDateTime, formatNumber } from "@/lib/format";
import { EMPTY_RANGE, parseRange, toRangeInput, type RangeInput } from "@/lib/range";
import { Alert, Badge, Button, cx, Input, ProgressBar, Spinner, Step, useNotifications } from "./ui";

const PAGE_SIZE = 100;
/** Matches the backend limit; Vercel rejects request bodies over 4.5 MB. */
const MAX_LIST_BYTES = 4 * 1024 * 1024;

export function ContactsPanel({
  list,
  onListChange,
  rangeInput,
  onRangeChange,
  refreshKey,
}: {
  list: ListSummary | null;
  onListChange: (list: ListSummary | null) => void;
  rangeInput: RangeInput;
  onRangeChange: (range: RangeInput) => void;
  refreshKey: number;
}) {
  const { confirm, toast } = useNotifications();
  const [lists, setLists] = useState<ListSummary[]>([]);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ContactsPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [anchor, setAnchor] = useState<number | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const listId = list?.id ?? null;
  const total = list?.total ?? 0;
  const { range, error: rangeError } = parseRange(rangeInput, total);
  const loading = listId !== null && !error && (data?.list.id !== listId || data.page !== page);

  useEffect(() => {
    api.contacts
      .list()
      .then((summaries) => {
        setLists(summaries);
        if (summaries[0]) onListChange(summaries[0]);
      })
      .catch((err) => setError(errorText(err)));
    // Load once on mount; onListChange is a stable state setter in the parent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!listId) return;
    let cancelled = false;
    api.contacts
      .page(listId, page, PAGE_SIZE)
      .then((result) => {
        if (cancelled) return;
        setData(result);
        onListChange(result.list);
        setLists((current) => current.map((l) => (l.id === result.list.id ? result.list : l)));
      })
      .catch((err) => !cancelled && setError(errorText(err)));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listId, page, refreshKey]);

  function chooseList(next: ListSummary | null) {
    onListChange(next);
    onRangeChange(EMPTY_RANGE);
    setAnchor(null);
    setPage(1);
    setError(null);
  }

  async function upload(file: File) {
    if (file.size > MAX_LIST_BYTES) {
      setError(`That file is ${formatBytes(file.size)}. Spreadsheets must be under 4 MB — split it into smaller files or delete unused columns.`);
      if (fileInput.current) fileInput.current.value = "";
      return;
    }
    setError(null);
    setUploadProgress(0);
    try {
      const summary = await api.contacts.upload(file, setUploadProgress);
      setLists((current) => [summary, ...current]);
      chooseList(summary);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setUploadProgress(null);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  async function removeList() {
    if (!list || !(await confirm({ title: "Delete contact list?", description: `Delete "${list.fileName}" and its sent/failed history from this app?`, confirmLabel: "Delete", tone: "danger" }))) return;
    try {
      await api.contacts.remove(list.id);
      const rest = lists.filter((l) => l.id !== list.id);
      setLists(rest);
      setData(null);
      chooseList(rest[0] ?? null);
      toast(`${list.fileName} was deleted.`, "success");
    } catch (err) {
      setError(errorText(err));
    }
  }

  function selectRange(from: number, to: number) {
    onRangeChange(toRangeInput({ from, to }));
    setAnchor(null);
    setPage(Math.ceil(from / PAGE_SIZE));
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

  const pageStart = (page - 1) * PAGE_SIZE + 1;
  const pageEnd = Math.min(page * PAGE_SIZE, total);
  const batchSize = range ? range.to - range.from + 1 : PAGE_SIZE;

  return (
    <Step
      number={2}
      title="Contacts"
      description="Upload an .xlsx file with Business Name, Location and Email columns, then choose which rows to email."
      actions={
        <>
          {lists.length > 0 && (
            <select
              value={listId ?? ""}
              onChange={(e) => chooseList(lists.find((l) => l.id === e.target.value) ?? null)}
              className="max-w-56 rounded-lg border border-zinc-300 bg-white px-2.5 py-2 text-sm text-zinc-700"
              aria-label="Uploaded lists"
            >
              {lists.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.fileName} · {formatNumber(l.total)} rows
                </option>
              ))}
            </select>
          )}
          <input
            ref={fileInput}
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="hidden"
            onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])}
          />
          <Button variant="primary" busy={uploadProgress !== null} onClick={() => fileInput.current?.click()}>
            Upload .xlsx
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {uploadProgress !== null && <ProgressBar value={uploadProgress} />}
        {error && <Alert tone="danger">{error}</Alert>}

        {!list && uploadProgress === null && (
          <button
            type="button"
            onClick={() => fileInput.current?.click()}
            className="flex w-full flex-col items-center gap-1 rounded-lg border-2 border-dashed border-zinc-300 px-4 py-10 text-center hover:border-indigo-400 hover:bg-indigo-50/30"
          >
            <span className="text-sm font-medium text-zinc-800">Click to upload your leads spreadsheet</span>
            <span className="text-xs text-zinc-500">.xlsx with a header row: Business Name · Location · Email</span>
          </button>
        )}

        {list && (
          <>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-zinc-600">
              <span className="font-medium text-zinc-900">{list.fileName}</span>
              <span>{formatNumber(list.total)} rows</span>
              <span>{formatNumber(list.valid)} valid emails</span>
              <span className="text-emerald-700">{formatNumber(list.sent)} sent</span>
              {list.failed > 0 && <span className="text-red-700">{formatNumber(list.failed)} failed</span>}
              <span className="text-xs text-zinc-400">
                Columns: {list.headers.businessName ?? "—"} / {list.headers.location ?? "—"} / {list.headers.email} · uploaded{" "}
                {formatDateTime(list.uploadedAt)}
              </span>
              <Button size="sm" variant="ghost" className="ml-auto" onClick={removeList}>
                Delete list
              </Button>
            </div>

            <RangeControls
              rangeInput={rangeInput}
              onRangeChange={(r) => {
                onRangeChange(r);
                setAnchor(null);
              }}
              count={range ? batchSize : null}
              error={rangeError}
              onThisPage={() => selectRange(pageStart, pageEnd)}
              onNextBatch={
                range
                  ? range.to < total
                    ? () => selectRange(range.to + 1, Math.min(total, range.to + batchSize))
                    : undefined
                  : () => selectRange(1, Math.min(total, PAGE_SIZE))
              }
              nextLabel={range ? `Next ${formatNumber(batchSize)} rows` : `First ${Math.min(total, PAGE_SIZE)} rows`}
            />
            <p className="text-xs text-zinc-500">
              {anchor !== null
                ? `Start set to row ${anchor}. Now click the last row you want to email.`
                : "Tip: click a row to set the start, then click another row (on any page) to set the end."}
            </p>

            <ContactsTable
              rows={data?.list.id === listId ? data.rows : []}
              loading={loading}
              range={range}
              anchor={anchor}
              onRowClick={clickRow}
            />

            <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-zinc-600">
              <span>
                Rows {formatNumber(pageStart)}–{formatNumber(pageEnd)} of {formatNumber(total)}
              </span>
              <div className="flex items-center gap-2">
                <Button size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                  ← Prev
                </Button>
                <select
                  value={page}
                  onChange={(e) => setPage(Number(e.target.value))}
                  className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs"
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
          </>
        )}
      </div>
    </Step>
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
  onThisPage: () => void;
  onNextBatch?: () => void;
  nextLabel: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg bg-zinc-50 px-3 py-2.5">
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
        <Button size="sm" onClick={onThisPage}>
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
  onRowClick,
}: {
  rows: ContactRow[];
  loading: boolean;
  range: { from: number; to: number } | null;
  anchor: number | null;
  onRowClick: (row: number, shiftKey: boolean) => void;
}) {
  return (
    <div className="relative max-h-[560px] overflow-auto rounded-lg border border-zinc-200">
      {loading && (
        <div className="absolute inset-0 z-20 flex items-start justify-center bg-white/60 pt-16">
          <Spinner className="size-5 text-indigo-600" />
        </div>
      )}
      <table className="w-full min-w-[640px] text-left text-sm">
        <thead className="sticky top-0 z-10 bg-zinc-50 text-xs uppercase tracking-wide text-zinc-500">
          <tr>
            <th className="w-16 px-3 py-2 font-medium">#</th>
            <th className="px-3 py-2 font-medium">Business name</th>
            <th className="px-3 py-2 font-medium">Location</th>
            <th className="px-3 py-2 font-medium">Email</th>
            <th className="w-28 px-3 py-2 font-medium">Status</th>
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
                  "cursor-pointer select-none",
                  inRange ? "bg-indigo-50 hover:bg-indigo-100/70" : "hover:bg-zinc-50",
                  anchor === contact.row && "outline outline-2 -outline-offset-2 outline-indigo-500",
                )}
              >
                <td className={cx("px-3 py-2 tabular-nums", inRange ? "font-semibold text-indigo-700" : "text-zinc-400")}>
                  {contact.row}
                </td>
                <td className="max-w-64 truncate px-3 py-2 text-zinc-900" title={contact.businessName}>
                  {contact.businessName || <span className="text-zinc-300">—</span>}
                </td>
                <td className="max-w-56 truncate px-3 py-2 text-zinc-600" title={contact.location}>
                  {contact.location || <span className="text-zinc-300">—</span>}
                </td>
                <td className={cx("max-w-64 truncate px-3 py-2", contact.valid ? "text-zinc-700" : "text-amber-700")} title={contact.email}>
                  {contact.email || <span className="text-zinc-300">—</span>}
                </td>
                <td className="px-3 py-2">
                  <StatusBadge contact={contact} />
                </td>
              </tr>
            );
          })}
          {rows.length === 0 && !loading && (
            <tr>
              <td colSpan={5} className="px-3 py-10 text-center text-zinc-400">
                No rows on this page.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function StatusBadge({ contact }: { contact: ContactRow }) {
  if (!contact.valid) return <Badge tone="warning">Invalid email</Badge>;
  if (contact.status === "sent") {
    return (
      <Badge tone="success" title={contact.lastAttemptAt ? `Sent ${formatDateTime(contact.lastAttemptAt)}` : undefined}>
        Sent
      </Badge>
    );
  }
  if (contact.status === "failed") {
    return (
      <Badge tone="danger" title={contact.error ?? undefined}>
        Failed
      </Badge>
    );
  }
  return <Badge>Not sent</Badge>;
}
