"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Bell, BookUser, ChartPie, FileUp, History, Layers, LayoutDashboard, LogOut, Mail, Menu, Send, Users, X } from "lucide-react";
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
import { Alert, Button, cx, NotificationsProvider, Skeleton, surface } from "./ui";

type View = "dashboard" | "analytics" | "import" | "leads" | "campaigns" | "bulk" | "outreach" | "notifications" | "history" | "senders";
const VIEWS: View[] = ["dashboard", "analytics", "import", "leads", "campaigns", "bulk", "outreach", "notifications", "history", "senders"];

/** The sidebar, in groups. Every item keeps its own route; the groups are only how they are read. */
const NAV_GROUPS: { label: string; items: { view: View; label: string; icon: ReactNode }[] }[] = [
  {
    label: "Overview",
    items: [
      { view: "dashboard", label: "Dashboard", icon: <LayoutDashboard /> },
      { view: "analytics", label: "Analytics", icon: <ChartPie /> },
    ],
  },
  {
    label: "Pipeline",
    items: [
      { view: "import", label: "Import Leads", icon: <FileUp /> },
      { view: "leads", label: "Leads", icon: <BookUser /> },
      { view: "campaigns", label: "Campaigns", icon: <Send /> },
      { view: "bulk", label: "Bulk Send", icon: <Layers /> },
      { view: "outreach", label: "Outreach Emails", icon: <Mail /> },
    ],
  },
  {
    label: "Workspace",
    items: [
      { view: "notifications", label: "Notifications", icon: <Bell /> },
      { view: "history", label: "History", icon: <History /> },
      { view: "senders", label: "Sender Accounts", icon: <Users /> },
    ],
  },
];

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
  /** The slide-over navigation, on screens too narrow for the sidebar. */
  const [menuOpen, setMenuOpen] = useState(false);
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

  // Escape closes the slide-over navigation.
  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => event.key === "Escape" && setMenuOpen(false);
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [menuOpen]);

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

  const navigation = (onNavigate?: () => void) => (
    <nav className="min-h-0 flex-1 space-y-5 overflow-y-auto px-3 pb-2 no-scrollbar" aria-label="Primary navigation">
      {NAV_GROUPS.map((group) => (
        <div key={group.label}>
          <p className="px-2.5 pb-1.5 text-[0.65rem] font-semibold tracking-[0.14em] text-zinc-400 uppercase">{group.label}</p>
          <div className="space-y-0.5">
            {group.items.map((item) => (
              <NavItem
                key={item.view}
                active={navActive(item.view)}
                onClick={() => {
                  go(item.view);
                  onNavigate?.();
                }}
                icon={item.icon}
              >
                {item.label}
              </NavItem>
            ))}
          </div>
        </div>
      ))}
    </nav>
  );

  const signOutButton = (
    <button
      type="button"
      onClick={signOut}
      className="group flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium text-zinc-600 transition-[background-color,color] duration-200 ease-out-soft hover:bg-zinc-100/80 hover:text-zinc-900"
    >
      <LogOut className="size-4 shrink-0 text-zinc-400 transition-transform duration-200 ease-out-soft group-hover:translate-x-0.5 group-hover:text-zinc-600" />
      Sign out
    </button>
  );

  return (
    <NotificationsProvider>
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-zinc-200/70 bg-white/85 px-4 backdrop-blur-xl lg:hidden">
        <button
          type="button"
          onClick={() => setMenuOpen(true)}
          aria-label="Open navigation"
          aria-expanded={menuOpen}
          className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-600 shadow-xs transition-colors duration-150 hover:bg-zinc-50 hover:text-zinc-900"
        >
          <Menu className="size-4.5" />
        </button>
        <Brand />
        <Button size="sm" onClick={signOut} className="ml-auto">Sign out</Button>
      </header>

      {menuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 animate-fade-in bg-zinc-950/40 backdrop-blur-[2px]" onClick={() => setMenuOpen(false)} role="presentation" />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Navigation"
            className="absolute inset-y-0 left-0 flex w-72 max-w-[85%] animate-slide-in flex-col border-r border-zinc-200/80 bg-white shadow-pop"
          >
            <div className="flex items-center justify-between gap-3 px-5 py-4">
              <Brand />
              <button
                type="button"
                onClick={() => setMenuOpen(false)}
                aria-label="Close navigation"
                className="flex size-8 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition-colors duration-150 hover:bg-zinc-100 hover:text-zinc-700"
              >
                <X className="size-4.5" />
              </button>
            </div>
            <div className="mx-3 mb-3 h-px bg-zinc-100" />
            {navigation(() => setMenuOpen(false))}
            <div className="border-t border-zinc-100 p-3">{signOutButton}</div>
          </div>
        </div>
      )}

      <div className="mx-auto flex max-w-360">
        <aside className="sticky top-0 hidden h-screen w-68 shrink-0 flex-col border-r border-zinc-200/70 bg-white/70 backdrop-blur-xl lg:flex">
          <div className="px-5 py-5">
            <Brand />
          </div>
          <div className="mx-3 mb-3 h-px bg-linear-to-r from-transparent via-zinc-200 to-transparent" />
          {navigation()}
          <div className="border-t border-zinc-100 p-3">{signOutButton}</div>
        </aside>
        <main className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <div className="mx-auto max-w-6xl">
            {view === "dashboard" && <CrmOverview onNavigate={(next) => go(next)} />}
            {view === "analytics" && <AnalyticsPage onNavigate={(next) => go(next)} />}
            {view === "senders" && <SenderPanel selected={account} onSelect={setAccount} onOpen={(selected) => openAccount(selected.id)} />}
            {view === "leads" && <LeadsPage onImport={() => go("import")} />}
            {view === "import" && <ContactsPanel list={list} onListChange={setList} rangeInput={rangeInput} onRangeChange={setRangeInput} refreshKey={rowsVersion} onSelectSender={setAccount} onStartCampaign={() => go("campaigns")} onOpenAccount={(id) => openAccount(id)} />}
            {(view === "campaigns" || view === "history") && !draft && (
              draftError ? <Alert tone="danger">Couldn’t load the saved email: {draftError} <button type="button" className="font-medium underline" onClick={() => setDraftAttempt((n) => n + 1)}>Try again</button></Alert> : <PanelsSkeleton />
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
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-linear-to-br from-indigo-500 to-violet-600 text-sm font-bold tracking-tight text-white shadow-brand">
        CO
      </span>
      <div className="min-w-0">
        <h1 className="truncate text-sm font-semibold tracking-tight text-zinc-900">Cold Outreach</h1>
        <p className="truncate text-xs text-zinc-500">Outbound CRM</p>
      </div>
    </div>
  );
}

function NavItem({ active, onClick, icon, children }: { active: boolean; onClick: () => void; icon: ReactNode; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cx(
        "group relative flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium",
        "transition-[background-color,color,box-shadow] duration-200 ease-out-soft",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40",
        active
          ? "bg-indigo-50/90 text-indigo-700 ring-1 ring-indigo-500/10 ring-inset"
          : "text-zinc-600 hover:bg-zinc-100/80 hover:text-zinc-900",
      )}
    >
      {active && (
        <span aria-hidden className="absolute top-1/2 left-0 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-linear-to-b from-indigo-500 to-violet-500" />
      )}
      <span
        aria-hidden
        className={cx(
          "flex shrink-0 items-center justify-center transition-transform duration-200 ease-out-soft group-hover:scale-110 [&_svg]:size-[1.05rem]",
          active ? "text-indigo-600" : "text-zinc-400 group-hover:text-zinc-600",
        )}
      >
        {icon}
      </span>
      <span className="truncate">{children}</span>
    </button>
  );
}

/** Stands in for the Campaigns and History panels while the saved email loads. */
function PanelsSkeleton() {
  return (
    <div className="space-y-5">
      {[0, 1].map((panel) => (
        <div key={panel} className={cx(surface, "overflow-hidden")}>
          <div className="flex items-center gap-3 border-b border-zinc-100 bg-zinc-50/40 px-5 py-4">
            <Skeleton className="size-6 rounded-lg" />
            <div className="space-y-2">
              <Skeleton className="h-3.5 w-40" />
              <Skeleton className="h-2.5 w-64" />
            </div>
          </div>
          <div className="space-y-3 px-5 py-5">
            <Skeleton className="h-3 w-full max-w-md" />
            <Skeleton className="h-3 w-full max-w-sm" />
            <Skeleton className="h-24 w-full" />
          </div>
        </div>
      ))}
    </div>
  );
}
