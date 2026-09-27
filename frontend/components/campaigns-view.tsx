"use client";

import { useEffect, useState } from "react";
import { Users } from "lucide-react";
import { api, EMAIL_KEYS, errorText, type Account, type EmailKey, type ListSummary } from "@/lib/api";
import { accountDraftFromTemplate, type AccountDraft, type Draft, type StepContent } from "@/lib/draft";
import { formatNumber, senderLabel } from "@/lib/format";
import { EMPTY_RANGE, type RangeInput, type RowRange } from "@/lib/range";
import { emailLabel, inSentence, useServerNow } from "@/lib/sequence";
import { InitialDayHint } from "./account-page";
import { TestEmail } from "./compose-panel";
import { LeadsBrowser } from "./leads-browser";
import { SendPanel } from "./send-panel";
import { Alert, Button, EmptyState, PageHeader, selectClass, Spinner, Step } from "./ui";

const NO_EMAIL: StepContent = { subject: "", body: "", attachmentChoice: "none", attachment: null };

/**
 * The Campaigns page: pick a sender and one of its lead files, choose the rows
 * and which email of the sequence to send (as saved for that sender under
 * Outreach Emails), then review and send. The History page shows the review and
 * recent campaigns only.
 */
export function CampaignsView({
  mode,
  account,
  onAccountChange,
  list,
  onListChange,
  rangeInput,
  onRangeChange,
  range,
  rangeError,
  email,
  onEmailChange,
  draft,
  onDraftChange,
  rowsVersion,
  onRowsChanged,
  onOpenAccount,
  onImport,
  onAddSender,
}: {
  mode: "campaigns" | "history";
  account: Account | null;
  onAccountChange: (account: Account | null) => void;
  list: ListSummary | null;
  onListChange: (list: ListSummary | null) => void;
  rangeInput: RangeInput;
  onRangeChange: (range: RangeInput) => void;
  range: RowRange | null;
  rangeError: string | null;
  email: EmailKey;
  onEmailChange: (email: EmailKey) => void;
  /** The Campaigns page settings: the pause between emails and whether to skip leads already emailed. */
  draft: Draft;
  onDraftChange: (patch: Partial<Draft>) => void;
  rowsVersion: number;
  onRowsChanged: () => void;
  onOpenAccount: (accountId: string) => void;
  onImport: () => void;
  onAddSender: () => void;
}) {
  const saved = useSavedEmails(account?.id ?? null, draft);
  const content = saved?.emails?.steps[email] ?? null;

  return (
    <div className="animate-fade-up space-y-5">
      {mode === "campaigns" ? (
        <PageHeader
          eyebrow="Sending"
          title="Campaigns"
          description="Pick the sender and one of its lead files, choose the rows and the email, then review and send."
        />
      ) : (
        <PageHeader eyebrow="Activity" title="History" description="The review step and the campaigns sent from this workspace." />
      )}
      {mode === "campaigns" && (
        <>
          <CampaignAudience
            account={account}
            onAccountChange={onAccountChange}
            list={list}
            onListChange={onListChange}
            rangeInput={rangeInput}
            onRangeChange={onRangeChange}
            rowsVersion={rowsVersion}
            onOpenAccount={onOpenAccount}
            onImport={onImport}
            onAddSender={onAddSender}
          />
          <CampaignEmail
            account={account}
            list={list}
            email={email}
            onEmailChange={onEmailChange}
            content={content}
            loading={Boolean(account) && !saved}
            error={saved?.error ?? null}
            onOpenAccount={onOpenAccount}
          />
        </>
      )}
      <SendPanel
        account={account}
        list={list}
        range={range}
        rangeError={rangeError}
        draft={{ ...draft, ...(content ?? NO_EMAIL) }}
        email={email}
        onDraftChange={onDraftChange}
        rowsVersion={rowsVersion}
        onRowsChanged={onRowsChanged}
        numbered={mode === "campaigns"}
        history={mode === "history"}
      />
    </div>
  );
}

/** The sender's saved emails, loaded each time the page opens so edits on its page show up. */
function useSavedEmails(accountId: string | null, campaigns: Draft) {
  const [state, setState] = useState<{ accountId: string; emails: AccountDraft | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    api.templates
      .account(accountId)
      .then((saved) => !cancelled && setState({ accountId, emails: accountDraftFromTemplate(saved.template, campaigns), error: null }))
      .catch((err) => !cancelled && setState({ accountId, emails: null, error: errorText(err) }));
    return () => {
      cancelled = true;
    };
    // The Campaigns page email only stands in for the initial email of a sender with nothing saved, as on its page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId]);
  return state?.accountId === accountId ? state : null;
}

function CampaignAudience({
  account,
  onAccountChange,
  list,
  onListChange,
  rangeInput,
  onRangeChange,
  rowsVersion,
  onOpenAccount,
  onImport,
  onAddSender,
}: {
  account: Account | null;
  onAccountChange: (account: Account | null) => void;
  list: ListSummary | null;
  onListChange: (list: ListSummary | null) => void;
  rangeInput: RangeInput;
  onRangeChange: (range: RangeInput) => void;
  rowsVersion: number;
  onOpenAccount: (accountId: string) => void;
  onImport: () => void;
  onAddSender: () => void;
}) {
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [lists, setLists] = useState<ListSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([api.accounts.list(), api.contacts.list()])
      .then(([accountList, summaries]) => {
        if (cancelled) return;
        setAccounts(accountList);
        setLists(summaries);
        // Open on the chosen sender, else the sender of the chosen file, else the first sender with leads.
        const sender =
          accountList.find((a) => a.id === account?.id) ??
          accountList.find((a) => a.id === list?.assignedSenderId) ??
          accountList.find((a) => summaries.some((l) => l.assignedSenderId === a.id)) ??
          accountList[0] ??
          null;
        if (sender?.id !== account?.id) onAccountChange(sender);
        const current = summaries.find((l) => l.id === list?.id && l.assignedSenderId === sender?.id);
        if (current) {
          onListChange(current);
        } else {
          onListChange(summaries.find((l) => l.assignedSenderId === sender?.id) ?? null);
          onRangeChange(EMPTY_RANGE);
        }
      })
      .catch((err) => !cancelled && setError(errorText(err)));
    return () => {
      cancelled = true;
    };
    // Picks the sender and file once, when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const own = (lists ?? []).filter((l) => l.assignedSenderId === account?.id);
  const leads = own.reduce((total, l) => total + l.total - (l.deleted ?? 0), 0);

  function chooseSender(id: string) {
    onAccountChange(accounts?.find((a) => a.id === id) ?? null);
    onListChange((lists ?? []).find((l) => l.assignedSenderId === id) ?? null);
    onRangeChange(EMPTY_RANGE);
  }

  function chooseFile(id: string) {
    onListChange(own.find((l) => l.id === id) ?? null);
    onRangeChange(EMPTY_RANGE);
  }

  function listLoaded(summary: ListSummary) {
    onListChange(summary);
    setLists((current) => current?.map((l) => (l.id === summary.id ? summary : l)) ?? current);
  }

  return (
    <Step number={1} title="Sender & leads" description="Pick the sender and one of its lead files, then choose the rows to send to in the table.">
      <div className="space-y-4">
        {error && <Alert tone="danger">{error}</Alert>}
        {!accounts || !lists ? (
          !error && (
            <div className="flex justify-center py-10">
              <Spinner className="size-5 text-indigo-600" />
            </div>
          )
        ) : accounts.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-300 bg-zinc-50/40">
            <EmptyState
              icon={<Users />}
              title="No sender accounts yet"
              description="Add the mailbox your campaigns send from to choose its lead files here."
              action={
                <Button variant="primary" onClick={onAddSender}>
                  Add a sender account
                </Button>
              }
            />
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-end gap-3 rounded-xl border border-zinc-200/70 bg-zinc-50/60 px-3.5 py-3">
              <label className="block min-w-0">
                <span className="mb-1 block text-sm font-medium text-zinc-700">Sender</span>
                <select value={account?.id ?? ""} onChange={(e) => chooseSender(e.target.value)} className={`${selectClass} w-72 max-w-full`} aria-label="Sender">
                  {!account && <option value="">Select a sender</option>}
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {senderLabel(a)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block min-w-0">
                <span className="mb-1 block text-sm font-medium text-zinc-700">Lead file</span>
                <select
                  value={list?.id ?? ""}
                  onChange={(e) => chooseFile(e.target.value)}
                  disabled={own.length === 0}
                  className={`${selectClass} w-72 max-w-full`}
                  aria-label="Lead file"
                >
                  {own.length === 0 && <option value="">No lead files assigned</option>}
                  {own.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.fileName} · {formatNumber(l.total)} rows
                    </option>
                  ))}
                </select>
              </label>
              {account && (
                <Button size="sm" variant="secondary" onClick={() => onOpenAccount(account.id)}>
                  Open sender page
                </Button>
              )}
              {own.length > 0 && (
                <span className="pb-2 text-xs text-zinc-500">
                  {formatNumber(own.length)} lead file{own.length === 1 ? "" : "s"} · {formatNumber(leads)} leads for this sender
                </span>
              )}
            </div>

            {account && own.length === 0 && (
              <Alert tone="warning">
                No lead files are assigned to {senderLabel(account)} yet.{" "}
                <button type="button" className="font-medium underline" onClick={onImport}>
                  Assign one on Import Leads
                </button>
                .
              </Alert>
            )}
            {list && list.assignedSenderId === account?.id && (
              <LeadsBrowser key={list.id} list={list} rangeInput={rangeInput} onRangeChange={onRangeChange} refreshKey={rowsVersion} onListLoaded={listLoaded} canDelete />
            )}
          </>
        )}
      </div>
    </Step>
  );
}

function CampaignEmail({
  account,
  list,
  email,
  onEmailChange,
  content,
  loading,
  error,
  onOpenAccount,
}: {
  account: Account | null;
  list: ListSummary | null;
  email: EmailKey;
  onEmailChange: (email: EmailKey) => void;
  content: StepContent | null;
  loading: boolean;
  error: string | null;
  onOpenAccount: (accountId: string) => void;
}) {
  const [now] = useServerNow();
  const name = account ? account.fromName || account.email : "";
  const written = Boolean(content && (content.subject.trim() || content.body.trim()));

  return (
    <Step number={2} title="Email" description="Pick which email to send. It is the email saved for this sender under Outreach Emails.">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm">
            <span className="font-medium text-zinc-700">Email to send</span>
            <select value={email} onChange={(e) => onEmailChange(e.target.value as EmailKey)} className={selectClass} aria-label="Email to send">
              {EMAIL_KEYS.map((key) => (
                <option key={key} value={key}>
                  {emailLabel(key)}
                </option>
              ))}
            </select>
          </label>
          {account && (
            <Button size="sm" variant="ghost" onClick={() => onOpenAccount(account.id)}>
              Edit on sender page
            </Button>
          )}
        </div>
        <InitialDayHint email={email} at={now} onUse={onEmailChange} />

        {!account ? (
          <p className="text-sm text-zinc-500">Choose a sender first.</p>
        ) : loading ? (
          <div className="flex justify-center py-6">
            <Spinner className="size-5 text-indigo-600" />
          </div>
        ) : error ? (
          <Alert tone="danger">Couldn’t load the emails saved for {name}: {error}</Alert>
        ) : !content || !written ? (
          <Alert tone="warning">
            There is no saved {inSentence(emailLabel(email))} for {name} yet. Write it on the sender’s page under Outreach Emails.
          </Alert>
        ) : (
          <>
            <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/40 p-4 text-sm">
              <p className="text-xs font-medium tracking-wide text-zinc-500 uppercase">
                {emailLabel(email)} saved for {name}
              </p>
              <p className="mt-1.5 font-medium text-zinc-900">{content.subject || <span className="text-zinc-400">No subject</span>}</p>
              <div className="mt-3 max-h-56 overflow-auto border-t border-zinc-200/70 pt-3 leading-6 whitespace-pre-wrap text-zinc-700">{content.body}</div>
              <p className="mt-3 text-xs text-zinc-500">
                Attachment:{" "}
                {content.attachmentChoice === "none"
                  ? "None"
                  : (content.attachment?.originalName ?? `the ${content.attachmentChoice} is missing. Pick it again on the sender’s page.`)}
              </p>
            </div>
            <TestEmail content={content} account={account} listId={list?.assignedSenderId === account.id ? list.id : undefined} />
          </>
        )}
      </div>
    </Step>
  );
}
