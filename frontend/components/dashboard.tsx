"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, BookUser, ChartPie, FileUp, History, Layers, LayoutDashboard, Mail, Send, Users } from "lucide-react";
import { api, errorText, signOut, type Account, type CampaignStep, type EmailKey, type ListSummary } from "@/lib/api";
import { useAutosave } from "@/lib/autosave";
import { driveCampaign, setCampaignRunnerActive } from "@/lib/campaign-runner";
import { browserDraftsMigrated, campaignsInput, draftFromTemplate, type Draft } from "@/lib/draft";
import { EMPTY_RANGE, parseRange } from "@/lib/range";
import { AccountPage, type AccountTab } from "./account-page";
import { AnalyticsPage } from "./analytics-page";
import { BulkSendPage } from "./bulk-send";
import { CampaignsView } from "./campaigns-view";
import { ContactsPanel } from "./contacts-panel";
import { LeadsPage } from "./leads-page";
import { SenderPanel } from "./sender-panel";
import { CrmOverview } from "./crm-overview";
import { NotificationsPanel } from "./notifications-panel";
import { OutreachEmails } from "./outreach-emails";
import { Alert, Button, NotificationsProvider, Spinner } from "./ui";

type View = "dashboard" | "analytics" | "import" | "leads" | "campaigns" | "bulk" | "outreach" | "notifications" | "history" | "senders";
const VIEWS: View[] = ["dashboard", "analytics", "import", "leads", "campaigns", "bulk", "outreach", "notifications", "history", "senders"];
const MOBILE_LABELS: Partial<Record<View, string>> = { import: "Import Leads", bulk: "Bulk Send", outreach: "Outreach", senders: "Senders" };

/** The open page, kept in the URL hash so refreshing or going back keeps it. */
type Location = { view: View; account?: undefined } | { view: "account"; account: { id: string; tab: AccountTab } };

function parseLocation(hash: string): Location {
  const [view, id, tab] = hash.replace(/^#\/?/, "").split("/");
  if (view === "account" && id) return { view: "account", account: { id, tab: tab === "leads" ? "leads" : "outreach" } };
  return { view: VIEWS.includes(view as View) ? (view as View) : "dashboard" };
}

function toHash(location: Location) {
  return location.view === "account" ? `#account/${location.account.id}/${location.account.tab}` : `#${location.view}`;
}

export default function Dashboard() {
  const [account, setAccount] = useState<Account | null>(null);
  const [list, setList] = useState<ListSummary | null>(null);
  const [rangeInput, setRangeInput] = useState(EMPTY_RANGE);
  // The Campaigns page email is saved in the database, not the browser.
  const [draft, setDraft] = useState<Draft | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [draftAttempt, setDraftAttempt] = useState(0);
  const draftRef = useRef<Draft | null>(null);
  const { schedule: saveDraft } = useAutosave((value: Draft) => api.templates.saveCampaigns(campaignsInput(value)));
  /** The email the Campaigns page sends, from the sender's Outreach Emails. */
  const [campaignEmail, setCampaignEmail] = useState<EmailKey>("initial");
  const [rowsVersion, setRowsVersion] = useState(0);
  const [location, setLocation] = useState<Location>(() => parseLocation(window.location.hash));
  const [review, setReview] = useState<CampaignStep | null>(null);
  const view = location.view;

  useEffect(() => {
    let cancelled = false;
    browserDraftsMigrated()
      .then(() => api.templates.campaigns())
      .then(({ template }) => {
        if (cancelled) return;
        draftRef.current = draftFromTemplate(template);
        setDraft(draftRef.current);
        setDraftError(null);
      })
      .catch((err) => !cancelled && setDraftError(errorText(err)));
    return () => {
      cancelled = true;
    };
  }, [draftAttempt]);

  useEffect(() => {
    api.contacts.list().then((lists) => setList((current) => current ?? lists[0] ?? null)).catch(() => undefined);
  }, []);

  // Running campaigns keep sending while the dashboard is open, whichever page is shown,
  // and scheduled bulk sends start from here when their time comes.
  useEffect(() => {
    setCampaignRunnerActive(true);
    const driveActive = () =>
      api.campaigns
        .list()
        .then((campaigns) => campaigns.filter((c) => c.status === "running" || c.status === "scheduled").forEach((c) => driveCampaign(c.id)))
        .catch(() => undefined);
    void driveActive();
    // Also picks up sends started, resumed or scheduled on another device.
    const timer = setInterval(driveActive, 60_000);
    return () => {
      clearInterval(timer);
      setCampaignRunnerActive(false);
    };
  }, []);

  useEffect(() => {
    const onHashChange = () => setLocation(parseLocation(window.location.hash));
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const navigate = useCallback((next: Location) => {
    const hash = toHash(next);
    if (window.location.hash === hash) setLocation(next);
    else window.location.hash = hash; // The hashchange listener updates the page.
  }, []);
  const go = (next: View) => navigate({ view: next });
  const openAccount = (id: string, reviewStep?: CampaignStep) => {
    setReview(reviewStep ?? null);
    navigate({ view: "account", account: { id, tab: "outreach" } });
  };

  const updateDraft = useCallback(
    (patch: Partial<Draft>) => {
      if (!draftRef.current) return;
      const next = { ...draftRef.current, ...patch };
      draftRef.current = next;
      setDraft(next);
      saveDraft(next);
    },
    [saveDraft],
  );
  const refreshRows = useCallback(() => setRowsVersion((v) => v + 1), []);
  const { range, error: rangeError } = parseRange(rangeInput, list?.total ?? 0);
  const navActive = (item: View) => view === item || (item === "outreach" && view === "account");

  return (
    <NotificationsProvider>
    <div className="min-h-screen bg-zinc-100">
      <header className="flex h-16 items-center border-b border-zinc-200 bg-white px-4 lg:hidden"><Brand /><Button size="sm" onClick={signOut} className="ml-auto">Sign out</Button></header>
      <div className="mx-auto flex max-w-360">
        <aside className="hidden min-h-screen w-64 shrink-0 border-r border-zinc-200 bg-white p-4 lg:flex lg:flex-col">
          <Brand />
          <nav className="mt-8 space-y-1" aria-label="Primary navigation">
            <NavItem active={navActive("dashboard")} onClick={() => go("dashboard")} icon={<LayoutDashboard />}>Dashboard</NavItem>
            <NavItem active={navActive("analytics")} onClick={() => go("analytics")} icon={<ChartPie />}>Analytics</NavItem>
            <NavItem active={navActive("import")} onClick={() => go("import")} icon={<FileUp />}>Import Leads</NavItem>
            <NavItem active={navActive("leads")} onClick={() => go("leads")} icon={<BookUser />}>Leads</NavItem>
            <NavItem active={navActive("campaigns")} onClick={() => go("campaigns")} icon={<Send />}>Campaigns</NavItem>
            <NavItem active={navActive("bulk")} onClick={() => go("bulk")} icon={<Layers />}>Bulk Send</NavItem>
            <NavItem active={navActive("outreach")} onClick={() => go("outreach")} icon={<Mail />}>Outreach Emails</NavItem>
            <NavItem active={navActive("notifications")} onClick={() => go("notifications")} icon={<Bell />}>Notifications</NavItem>
            <NavItem active={navActive("history")} onClick={() => go("history")} icon={<History />}>History</NavItem>
            <NavItem active={navActive("senders")} onClick={() => go("senders")} icon={<Users />}>Sender Accounts</NavItem>
          </nav>
          <Button size="sm" variant="ghost" className="mt-auto justify-start" onClick={signOut}>Sign out</Button>
        </aside>
        <main className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-6xl">
            <div className="mb-5 flex gap-1 overflow-auto border-b border-zinc-200 lg:hidden">
              {VIEWS.map((item) => <button key={item} type="button" onClick={() => go(item)} className={`shrink-0 px-3 py-2 text-sm font-medium capitalize ${navActive(item) ? "border-b-2 border-indigo-600 text-indigo-700" : "text-zinc-600"}`}>{MOBILE_LABELS[item] ?? item}</button>)}
            </div>
            {view === "dashboard" && <CrmOverview onNavigate={(next) => go(next)} />}
            {view === "analytics" && <AnalyticsPage onNavigate={(next) => go(next)} />}
            {view === "senders" && <SenderPanel selected={account} onSelect={setAccount} onOpen={(selected) => openAccount(selected.id)} />}
            {view === "leads" && <LeadsPage onImport={() => go("import")} />}
            {view === "import" && <ContactsPanel list={list} onListChange={setList} rangeInput={rangeInput} onRangeChange={setRangeInput} refreshKey={rowsVersion} onSelectSender={setAccount} onStartCampaign={() => go("campaigns")} onOpenAccount={(id) => openAccount(id)} />}
            {(view === "campaigns" || view === "history") && !draft && (
              draftError ? <Alert tone="danger">Couldn’t load the saved email: {draftError} <button type="button" className="font-medium underline" onClick={() => setDraftAttempt((n) => n + 1)}>Try again</button></Alert> : <div className="flex justify-center py-16"><Spinner className="size-5 text-indigo-600" /></div>
            )}
            {(view === "campaigns" || view === "history") && draft && (
              <CampaignsView
                mode={view}
                account={account}
                onAccountChange={setAccount}
                list={list}
                onListChange={setList}
                rangeInput={rangeInput}
                onRangeChange={setRangeInput}
                range={range}
                rangeError={rangeError}
                email={campaignEmail}
                onEmailChange={setCampaignEmail}
                draft={draft}
                onDraftChange={updateDraft}
                rowsVersion={rowsVersion}
                onRowsChanged={refreshRows}
                onOpenAccount={(id) => openAccount(id)}
                onImport={() => go("import")}
                onAddSender={() => go("senders")}
              />
            )}
            {view === "bulk" && <BulkSendPage onOpenAccount={(id) => openAccount(id)} onImport={() => go("import")} onAddSender={() => go("senders")} />}
            {view === "outreach" && <OutreachEmails onOpen={(id) => openAccount(id)} onAddSender={() => go("senders")} />}
            {view === "notifications" && <NotificationsPanel onOpenAccount={openAccount} />}
            {location.view === "account" && (
              <AccountPage
                key={location.account.id}
                accountId={location.account.id}
                tab={location.account.tab}
                initialReview={review}
                onTabChange={(tab) => {
                  setReview(null);
                  navigate({ view: "account", account: { id: location.account.id, tab } });
                }}
                onBack={() => go("outreach")}
                onImport={() => go("import")}
              />
            )}
          </div>
        </main>
      </div>
    </div>
    </NotificationsProvider>
  );
}

function Brand() {
  return <div className="flex items-center gap-3"><span className="flex size-9 items-center justify-center bg-indigo-600 text-sm font-bold text-white">CO</span><div><h1 className="text-sm font-semibold text-zinc-900">Cold Outreach</h1><p className="text-xs text-zinc-500">Outbound CRM</p></div></div>;
}

function NavItem({ active, onClick, icon, children }: { active: boolean; onClick: () => void; icon: React.ReactNode; children: React.ReactNode }) {
  return <button type="button" onClick={onClick} className={`flex w-full items-center gap-3 px-3 py-2.5 text-sm font-medium ${active ? "bg-indigo-50 text-indigo-700" : "text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900"}`}><span className="size-4">{icon}</span>{children}</button>;
}
