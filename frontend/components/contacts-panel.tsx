"use client";

import { useEffect, useRef, useState } from "react";
import { api, errorText, type Account, type ListSummary } from "@/lib/api";
import { formatBytes, formatDateTime, formatNumber, senderLabel } from "@/lib/format";
import { EMPTY_RANGE, type RangeInput } from "@/lib/range";
import { LeadsBrowser } from "./leads-browser";
import { Alert, Badge, Button, cx, ProgressBar, Step, useNotifications } from "./ui";

/** Matches the backend limit; Vercel rejects request bodies over 4.5 MB. */
const MAX_LIST_BYTES = 4 * 1024 * 1024;

export function ContactsPanel({
  list,
  onListChange,
  rangeInput,
  onRangeChange,
  refreshKey,
  onSelectSender,
  onStartCampaign,
  onOpenAccount,
}: {
  list: ListSummary | null;
  onListChange: (list: ListSummary | null) => void;
  rangeInput: RangeInput;
  onRangeChange: (range: RangeInput) => void;
  refreshKey: number;
  onSelectSender: (account: Account | null) => void;
  onStartCampaign: () => void;
  /** Opens the outreach page of the sender a file is assigned to. */
  onOpenAccount?: (accountId: string) => void;
}) {
  const { confirm, toast } = useNotifications();
  const [lists, setLists] = useState<ListSummary[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const listId = list?.id ?? null;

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
    api.accounts.list().then(setAccounts).catch((err) => setError(errorText(err)));
  }, []);

  function chooseList(next: ListSummary | null) {
    onListChange(next);
    onRangeChange(EMPTY_RANGE);
    setError(null);
  }

  /** The table reports the file's latest counts after each page load or deleted row. */
  function listLoaded(summary: ListSummary) {
    onListChange(summary);
    setLists((current) => current.map((item) => (item.id === summary.id ? summary : item)));
  }

  async function upload(file: File) {
    if (file.size > MAX_LIST_BYTES) {
      setError(`That file is ${formatBytes(file.size)}. Spreadsheets must be under 4 MB — split it into smaller files or delete unused columns.`);
      if (fileInput.current) fileInput.current.value = "";
      return;
    }
    setError(null);
    setUploadProgress(0);
    let summary: ListSummary;
    try {
      summary = await api.contacts.upload(file, setUploadProgress);
      setLists((current) => [summary, ...current]);
      chooseList(summary);
    } catch (err) {
      setError(errorText(err));
      return;
    } finally {
      setUploadProgress(null);
      if (fileInput.current) fileInput.current.value = "";
    }
    await promptAssignment(summary);
  }

  /** Right after an import, asks which sender the whole file belongs to. */
  async function promptAssignment(summary: ListSummary) {
    if (accounts.length === 0) return;
    let chosen = accounts[0].id;
    const confirmed = await confirm({
      title: "Assign this file to:",
      description: (
        <AssignChoice
          summary={summary}
          accounts={accounts}
          onChange={(accountId) => {
            chosen = accountId;
          }}
        />
      ),
      confirmLabel: "Assign file",
      tone: "primary",
    });
    if (confirmed) await assignSender(chosen, summary);
  }

  async function removeList() {
    if (!list || !(await confirm({ title: "Delete contact list?", description: `Delete "${list.fileName}"? All of its leads and their send history are removed from the database. This can't be undone.`, confirmLabel: "Delete", tone: "danger" }))) return;
    try {
      await api.contacts.remove(list.id);
      const rest = lists.filter((l) => l.id !== list.id);
      setLists(rest);
      chooseList(rest[0] ?? null);
      toast(`${list.fileName} was deleted.`, "success");
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function assignSender(accountId: string, target: ListSummary | null = list) {
    if (!target) return;
    try {
      const updated = await api.contacts.assignSender(target.id, accountId || null);
      onListChange(updated);
      setLists((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      onSelectSender(accounts.find((account) => account.id === accountId) ?? null);
      toast(accountId ? "Sender assigned to this lead file." : "Sender assignment cleared.", "success");
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <Step
      number={2}
      title="Import Leads"
      description="Each XLSX remains a separate lead file. Upload, assign one sender, then start a campaign for that file."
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
            Import XLSX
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
            <span className="text-sm font-medium text-zinc-800">Import an XLSX lead file</span>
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
              {(list.deleted ?? 0) > 0 && <span className="text-zinc-500">{formatNumber(list.deleted ?? 0)} deleted</span>}
              <span className="text-xs text-zinc-400">
                Columns: {list.headers.businessName ?? "—"} / {list.headers.location ?? "—"} / {list.headers.email} · uploaded{" "}
                {formatDateTime(list.uploadedAt)}
              </span>
              <Button size="sm" variant="ghost" className="ml-auto" onClick={removeList}>
                Delete list
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  // The Campaigns page opens on this file's sender.
                  onSelectSender(accounts.find((account) => account.id === list.assignedSenderId) ?? null);
                  onStartCampaign();
                }}
                disabled={!list.assignedSenderId}
              >
                Start campaign
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-2 rounded-lg bg-zinc-50 px-3 py-2.5 text-sm">
              <label className="font-medium text-zinc-700" htmlFor="assigned-sender">Assigned sender</label>
              <select
                id="assigned-sender"
                value={list.assignedSenderId ?? ""}
                onChange={(event) => void assignSender(event.target.value)}
                className="min-w-64 rounded-lg border border-zinc-300 bg-white px-2.5 py-2 text-sm text-zinc-700"
              >
                <option value="">Select a sender account</option>
                {accounts.map((account) => <option key={account.id} value={account.id}>{senderLabel(account)}</option>)}
              </select>
              {!list.assignedSenderId && <Badge tone="warning">Sender unavailable</Badge>}
              {list.assignedSenderId && !accounts.some((account) => account.id === list.assignedSenderId) && <Badge tone="danger">Sender unavailable</Badge>}
              {list.assignedSenderId && onOpenAccount && accounts.some((account) => account.id === list.assignedSenderId) && (
                <Button size="sm" variant="secondary" onClick={() => onOpenAccount(list.assignedSenderId!)}>
                  Open sender page
                </Button>
              )}
              <span className="text-xs text-zinc-500">All initial emails and follow-ups for this file use this SMTP account.</span>
            </div>

            <LeadsBrowser key={list.id} list={list} rangeInput={rangeInput} onRangeChange={onRangeChange} refreshKey={refreshKey} onListLoaded={listLoaded} canDelete />
          </>
        )}
      </div>
    </Step>
  );
}

function AssignChoice({ summary, accounts, onChange }: { summary: ListSummary; accounts: Account[]; onChange: (accountId: string) => void }) {
  const [chosen, setChosen] = useState(accounts[0]?.id ?? "");
  return (
    <div className="space-y-3">
      <p>
        All {formatNumber(summary.total)} leads in <span className="font-medium text-zinc-800">{summary.fileName}</span> will be emailed from this sender. You can change it later.
      </p>
      <div className="space-y-1.5">
        {accounts.map((account) => (
          <label key={account.id} className={cx("flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2", chosen === account.id ? "border-indigo-500 bg-indigo-50/60" : "border-zinc-200")}>
            <input
              type="radio"
              name="assign-file-to"
              checked={chosen === account.id}
              onChange={() => {
                setChosen(account.id);
                onChange(account.id);
              }}
              className="size-4 accent-indigo-600"
            />
            <span className="truncate text-zinc-800">{senderLabel(account)}</span>
          </label>
        ))}
      </div>
    </div>
  );
}
