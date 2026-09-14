"use client";

import { useCallback, useEffect, useState } from "react";
import { signOut, type Account, type ListSummary } from "@/lib/api";
import { loadDraft, saveDraft, type Draft } from "@/lib/draft";
import { EMPTY_RANGE, parseRange } from "@/lib/range";
import { ComposePanel } from "./compose-panel";
import { ContactsPanel } from "./contacts-panel";
import { SendPanel } from "./send-panel";
import { SenderPanel } from "./sender-panel";
import { Button, NotificationsProvider } from "./ui";

export default function Dashboard() {
  const [account, setAccount] = useState<Account | null>(null);
  const [list, setList] = useState<ListSummary | null>(null);
  const [rangeInput, setRangeInput] = useState(EMPTY_RANGE);
  const [draft, setDraft] = useState<Draft>(loadDraft);
  const [rowsVersion, setRowsVersion] = useState(0);

  useEffect(() => saveDraft(draft), [draft]);

  const updateDraft = useCallback((patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch })), []);
  const refreshRows = useCallback(() => setRowsVersion((v) => v + 1), []);
  const { range, error: rangeError } = parseRange(rangeInput, list?.total ?? 0);

  return (
    <NotificationsProvider>
    <div className="min-h-full bg-zinc-100/70">
      <header className="border-b border-zinc-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-3 sm:px-6">
          <span className="flex size-8 items-center justify-center rounded-lg bg-indigo-600 text-sm font-bold text-white">CO</span>
          <div>
            <h1 className="text-base font-semibold text-zinc-900">Cold Outreach</h1>
            <p className="text-xs text-zinc-500">Personalized emails with a video or document, sent from your own mailbox.</p>
          </div>
          <Button size="sm" onClick={signOut} className="ml-auto">
            Sign out
          </Button>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-5 px-4 py-6 sm:px-6">
        <SenderPanel selected={account} onSelect={setAccount} />
        <ContactsPanel
          list={list}
          onListChange={setList}
          rangeInput={rangeInput}
          onRangeChange={setRangeInput}
          refreshKey={rowsVersion}
        />
        <ComposePanel draft={draft} onChange={updateDraft} account={account} />
        <SendPanel
          account={account}
          list={list}
          range={range}
          rangeError={rangeError}
          draft={draft}
          onDraftChange={updateDraft}
          rowsVersion={rowsVersion}
          onRowsChanged={refreshRows}
        />
      </main>
    </div>
    </NotificationsProvider>
  );
}
