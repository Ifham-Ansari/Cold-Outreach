"use client";

import { useEffect, useState } from "react";
import { BarChart3, CheckCircle2, Clock3, Mail, Reply, Send, Trophy, Users, XCircle } from "lucide-react";
import { api, CAMPAIGN_STEPS, errorText, type Campaign, type LeadStats, type ListSummary } from "@/lib/api";
import { formatDateTime, formatNumber } from "@/lib/format";
import { stepLabel } from "@/lib/sequence";
import { formatDay, HorizontalBars, Legend, SERIES_COLORS, StackedColumns, type ColumnSeries } from "./charts";
import { Alert, Badge, Button, Spinner } from "./ui";

const CHART_DAYS = 30;
const DAILY_SERIES: ColumnSeries<"initial" | "followups">[] = [
  { key: "initial", label: "Initial emails", color: SERIES_COLORS[0] },
  { key: "followups", label: "Follow-ups", color: SERIES_COLORS[1] },
];

export function CrmOverview({ onNavigate }: { onNavigate: (view: "import" | "campaigns" | "history" | "leads") => void }) {
  const [lists, setLists] = useState<ListSummary[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [stats, setStats] = useState<LeadStats | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api.contacts.list(), api.campaigns.list(), api.leads.stats(CHART_DAYS)])
      .then(([nextLists, nextCampaigns, nextStats]) => {
        setLists(nextLists);
        setCampaigns(nextCampaigns);
        setStats(nextStats);
      })
      .catch((err) => setError(errorText(err)));
  }, []);

  const totalLeads = lists.reduce((total, list) => total + list.total, 0);
  const totalSent = lists.reduce((total, list) => total + list.sent, 0);
  const totalFailed = lists.reduce((total, list) => total + list.failed, 0);
  const active = campaigns.filter((campaign) => campaign.status === "running").length;

  return (
    <div className="space-y-6">
      <section className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-indigo-700">Workspace overview</p>
          <h2 className="mt-1 text-2xl font-semibold text-zinc-950">Outreach dashboard</h2>
          <p className="mt-1 text-sm text-zinc-500">Monitor imported lead files, sending activity, and campaign results.</p>
        </div>
        <Button variant="primary" onClick={() => onNavigate("import")}>Import leads</Button>
      </section>

      {error && <Alert tone="danger">{error}</Alert>}

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Metric icon={<Users />} label="Imported leads" value={formatNumber(totalLeads)} detail={`${formatNumber(lists.length)} lead files`} tone="indigo" />
        <Metric icon={<Send />} label="Emails sent" value={formatNumber(totalSent)} detail={`${formatNumber(totalFailed)} failed`} tone="emerald" />
        <Metric icon={<Clock3 />} label="Live campaigns" value={formatNumber(active)} detail={active ? "Currently sending" : "Nothing sending now"} tone="amber" />
        <Metric icon={<Mail />} label="Campaign history" value={formatNumber(campaigns.length)} detail="Saved campaign records" tone="rose" />
      </section>

      <LeadResults stats={stats} />
      {stats ? <Charts stats={stats} onNavigate={onNavigate} /> : !error && <div className="flex justify-center py-10"><Spinner className="size-5 text-indigo-600" /></div>}

      <section className="grid gap-5 xl:grid-cols-[1.45fr_0.9fr]">
        <div className="border border-zinc-200 bg-white">
          <div className="flex items-center justify-between border-b border-zinc-100 px-5 py-4">
            <div>
              <h3 className="text-sm font-semibold text-zinc-900">Recent campaigns</h3>
              <p className="mt-0.5 text-xs text-zinc-500">Latest send activity across all imported files.</p>
            </div>
            <Button size="sm" variant="ghost" onClick={() => onNavigate("history")}>View history</Button>
          </div>
          <div className="divide-y divide-zinc-100">
            {campaigns.slice(0, 5).map((campaign) => (
              <div key={campaign.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3 text-sm">
                <div className="min-w-44 flex-1">
                  <p className="truncate font-medium text-zinc-900">{campaign.campaignName || campaign.listName}</p>
                  <p className="mt-0.5 truncate text-xs text-zinc-500">{campaign.listName} · {campaign.accountEmail}</p>
                </div>
                <Badge tone={campaign.status === "completed" ? "success" : campaign.status === "running" ? "info" : campaign.status === "stopped" ? "danger" : "neutral"}>{campaign.status}</Badge>
                <span className="text-xs tabular-nums text-zinc-600">{campaign.sent} sent</span>
                <span className="text-xs text-zinc-500">{formatDateTime(campaign.createdAt)}</span>
              </div>
            ))}
            {campaigns.length === 0 && <Empty text="No campaigns yet. Import a lead file to begin." />}
          </div>
        </div>

        <div className="border border-zinc-200 bg-white">
          <div className="border-b border-zinc-100 px-5 py-4">
            <h3 className="text-sm font-semibold text-zinc-900">Lead files</h3>
            <p className="mt-0.5 text-xs text-zinc-500">Each file keeps its own assigned SMTP sender.</p>
          </div>
          <div className="divide-y divide-zinc-100">
            {lists.slice(0, 5).map((list) => (
              <div key={list.id} className="px-5 py-3">
                <div className="flex items-center justify-between gap-3"><p className="truncate text-sm font-medium text-zinc-900">{list.fileName}</p><span className="shrink-0 text-xs text-zinc-500">{formatNumber(list.total)} leads</span></div>
                <p className="mt-1 text-xs text-zinc-500">{list.assignedSenderId ? "Sender assigned" : "Sender needs assignment"}</p>
              </div>
            ))}
            {lists.length === 0 && <Empty text="No XLSX lead files have been imported." />}
          </div>
        </div>
      </section>
    </div>
  );
}

/** Of the leads that got the initial email, e.g. "12% of emailed leads". */
function share(value: number, stats: LeadStats) {
  return stats.totals.emailed ? `${Math.round((value / stats.totals.emailed) * 100)}% of emailed leads` : "No emails sent yet";
}

/** Replied, won and lost, then how many leads each follow-up has reached. */
function LeadResults({ stats }: { stats: LeadStats | null }) {
  const value = (n: number | undefined) => (stats && n !== undefined ? formatNumber(n) : "—");
  const detail = (n: number | undefined) => (stats && n !== undefined ? share(n, stats) : "Loading…");
  return (
    <>
      <section className="space-y-2">
        <h3 className="text-sm font-semibold text-zinc-900">Replies & results</h3>
        <div className="grid gap-3 sm:grid-cols-3">
          <Metric icon={<Reply />} label="Replied" value={value(stats?.totals.replied)} detail={detail(stats?.totals.replied)} tone="indigo" />
          <Metric icon={<Trophy />} label="Won" value={value(stats?.totals.won)} detail={detail(stats?.totals.won)} tone="emerald" />
          <Metric icon={<XCircle />} label="Lost" value={value(stats?.totals.lost)} detail={detail(stats?.totals.lost)} tone="rose" />
        </div>
      </section>
      <section className="space-y-2">
        <h3 className="text-sm font-semibold text-zinc-900">Follow-ups sent</h3>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {CAMPAIGN_STEPS.slice(1).map((step) => {
            const sent = stats?.steps.find((s) => s.step === step)?.sent;
            return (
              <div key={step} className="border border-zinc-200 bg-white p-4">
                <p className="text-sm font-medium text-zinc-700">{stepLabel(step)}</p>
                <p className="mt-2 text-2xl font-semibold text-zinc-950">{value(sent)}</p>
                <p className="mt-1 text-xs text-zinc-500">{detail(sent)}</p>
              </div>
            );
          })}
        </div>
      </section>
    </>
  );
}

function Charts({ stats, onNavigate }: { stats: LeadStats; onNavigate: (view: "leads") => void }) {
  const [table, setTable] = useState(false);
  const sentInWindow = stats.daily.reduce((total, day) => total + day.initial + day.followups, 0);
  const { emailed, replied, conversation, won, lost } = stats.totals;
  return (
    <>
      <section className="border border-zinc-200 bg-white">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-100 px-5 py-4">
          <div>
            <h3 className="text-sm font-semibold text-zinc-900">Emails sent, last {CHART_DAYS} days</h3>
            <p className="mt-0.5 text-xs text-zinc-500">
              {formatNumber(sentInWindow)} emails in total, per day and split by initial email and follow-up.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <Legend series={DAILY_SERIES} />
            <Button size="sm" variant="ghost" onClick={() => setTable((shown) => !shown)} aria-pressed={table}>
              {table ? "Show chart" : "Show table"}
            </Button>
          </div>
        </div>
        <div className="px-5 py-5">
          {table ? (
            <div className="max-h-72 overflow-auto rounded-lg border border-zinc-200">
              <table className="w-full text-left text-sm">
                <thead className="sticky top-0 bg-zinc-50 text-xs uppercase tracking-wide text-zinc-500">
                  <tr>
                    <th className="px-3 py-2 font-medium">Day</th>
                    <th className="px-3 py-2 text-right font-medium">Initial emails</th>
                    <th className="px-3 py-2 text-right font-medium">Follow-ups</th>
                    <th className="px-3 py-2 text-right font-medium">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 tabular-nums">
                  {[...stats.daily].reverse().map((day) => (
                    <tr key={day.date}>
                      <td className="px-3 py-1.5 text-zinc-700">{formatDay(day.date)}</td>
                      <td className="px-3 py-1.5 text-right text-zinc-700">{formatNumber(day.initial)}</td>
                      <td className="px-3 py-1.5 text-right text-zinc-700">{formatNumber(day.followups)}</td>
                      <td className="px-3 py-1.5 text-right font-medium text-zinc-900">{formatNumber(day.initial + day.followups)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : sentInWindow === 0 ? (
            <Empty text={`No emails were sent in the last ${CHART_DAYS} days.`} />
          ) : (
            <StackedColumns data={stats.daily} series={DAILY_SERIES} label={`Emails sent per day, last ${CHART_DAYS} days`} />
          )}
        </div>
      </section>

      <section className="grid gap-5 lg:grid-cols-2">
        <div className="border border-zinc-200 bg-white">
          <div className="border-b border-zinc-100 px-5 py-4">
            <h3 className="text-sm font-semibold text-zinc-900">Leads reached at each step</h3>
            <p className="mt-0.5 text-xs text-zinc-500">How many leads got each email of the sequence, and the share of emailed leads.</p>
          </div>
          <div className="px-4 py-4">
            <HorizontalBars
              rows={stats.steps.map((step) => ({ label: stepLabel(step.step), value: step.sent }))}
              color={SERIES_COLORS[0]}
              base={emailed || undefined}
              baseLabel="emailed leads"
            />
          </div>
        </div>
        <div className="border border-zinc-200 bg-white">
          <div className="flex items-start justify-between gap-3 border-b border-zinc-100 px-5 py-4">
            <div>
              <h3 className="text-sm font-semibold text-zinc-900">Replies & outcomes</h3>
              <p className="mt-0.5 text-xs text-zinc-500">As marked on the Leads page, with the share of emailed leads.</p>
            </div>
            <Button size="sm" variant="ghost" onClick={() => onNavigate("leads")}>View leads</Button>
          </div>
          <div className="px-4 py-4">
            <HorizontalBars
              rows={[
                { label: "Replied", value: replied },
                { label: "Conversation", value: conversation },
                { label: "Won", value: won },
                { label: "Lost", value: lost },
              ]}
              color={SERIES_COLORS[0]}
              base={emailed || undefined}
              baseLabel="emailed leads"
            />
          </div>
        </div>
      </section>
    </>
  );
}

function Metric({ icon, label, value, detail, tone }: { icon: React.ReactNode; label: string; value: string; detail: string; tone: "indigo" | "emerald" | "amber" | "rose" }) {
  const tones = { indigo: "bg-indigo-50 text-indigo-700", emerald: "bg-emerald-50 text-emerald-700", amber: "bg-amber-50 text-amber-700", rose: "bg-rose-50 text-rose-700" };
  return <div className="border border-zinc-200 bg-white p-4"><div className="flex items-center justify-between"><span className={`flex size-9 items-center justify-center ${tones[tone]}`}>{icon}</span><BarChart3 className="size-4 text-zinc-300" /></div><p className="mt-4 text-2xl font-semibold tabular-nums text-zinc-950">{value}</p><p className="mt-1 text-sm font-medium text-zinc-700">{label}</p><p className="mt-1 text-xs text-zinc-500">{detail}</p></div>;
}

function Empty({ text }: { text: string }) {
  return <div className="px-5 py-10 text-center text-sm text-zinc-500"><CheckCircle2 className="mx-auto mb-2 size-5 text-zinc-300" />{text}</div>;
}
