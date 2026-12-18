"use client";

import { useEffect, useState, type ReactNode } from "react";
import { BarChart3, Clock3, FileUp, Mail, Reply, Send, ThumbsDown, Trophy, Users, XCircle } from "lucide-react";
import { api, CAMPAIGN_STEPS, errorText, type CampaignSummary, type LeadStats, type ListSummary } from "@/lib/api";
import { formatDateTime, formatNumber } from "@/lib/format";
import { stepLabel } from "@/lib/sequence";
import { formatDay, HorizontalBars, Legend, SERIES_COLORS, StackedColumns, type ColumnSeries } from "./charts";
import { Alert, Badge, Button, Card, EmptyState, PageHeader, Skeleton, SkeletonLines, SkeletonStats, StatCard, surface, cx } from "./ui";

const CHART_DAYS = 30;
const DAILY_SERIES: ColumnSeries<"initial" | "followups">[] = [
  { key: "initial", label: "Initial emails", color: SERIES_COLORS[0] },
  { key: "followups", label: "Follow-ups", color: SERIES_COLORS[1] },
];

export function CrmOverview({ onNavigate }: { onNavigate: (view: "import" | "campaigns" | "history" | "leads") => void }) {
  const [lists, setLists] = useState<ListSummary[]>([]);
  const [campaigns, setCampaigns] = useState<CampaignSummary[]>([]);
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
  // Lists, campaigns and stats all arrive together, so the stats stand in for the whole page.
  const loading = !stats && !error;

  return (
    <div className="animate-fade-up space-y-7">
      <PageHeader
        eyebrow="Workspace overview"
        title="Outreach dashboard"
        description="Monitor imported lead files, sending activity, and campaign results."
        actions={
          <Button variant="primary" onClick={() => onNavigate("import")}>
            <FileUp className="size-4" aria-hidden />
            Import leads
          </Button>
        }
      />

      {error && <Alert tone="danger">{error}</Alert>}

      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {loading ? (
          <SkeletonStats count={4} />
        ) : (
          <>
            <StatCard icon={<Users />} tone="indigo" label="Imported leads" value={formatNumber(totalLeads)} detail={`${formatNumber(lists.length)} lead files`} />
            <StatCard icon={<Send />} tone="emerald" label="Emails sent" value={formatNumber(totalSent)} detail={`${formatNumber(totalFailed)} failed`} />
            <StatCard icon={<Clock3 />} tone="amber" label="Live campaigns" value={formatNumber(active)} detail={active ? "Currently sending" : "Nothing sending now"} />
            <StatCard icon={<Mail />} tone="violet" label="Campaign history" value={formatNumber(campaigns.length)} detail="Saved campaign records" />
          </>
        )}
      </section>

      <LeadResults stats={stats} loading={loading} />
      {stats ? <Charts stats={stats} onNavigate={onNavigate} /> : loading && <ChartsSkeleton />}

      <section className="grid gap-5 xl:grid-cols-[1.45fr_0.9fr]">
        <Card
          title="Recent campaigns"
          subtitle="Latest send activity across all imported files."
          actions={
            <Button size="sm" variant="ghost" onClick={() => onNavigate("history")}>
              View history
            </Button>
          }
          bodyClassName=""
        >
          {loading ? (
            <div className="px-5 py-5">
              <SkeletonLines rows={4} />
            </div>
          ) : (
            <div className="divide-y divide-zinc-100">
              {campaigns.slice(0, 5).map((campaign) => (
                <div key={campaign.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3 text-sm transition-colors duration-150 hover:bg-zinc-50/70">
                  <div className="min-w-44 flex-1">
                    <p className="truncate font-medium text-zinc-900">{campaign.campaignName || campaign.listName}</p>
                    <p className="mt-0.5 truncate text-xs text-zinc-500">{campaign.listName} · {campaign.accountEmail}</p>
                  </div>
                  <Badge tone={campaign.status === "completed" ? "success" : campaign.status === "running" ? "info" : campaign.status === "stopped" ? "danger" : "neutral"}>{campaign.status}</Badge>
                  <span className="text-xs tabular-nums text-zinc-600">{campaign.sent} sent</span>
                  <span className="text-xs text-zinc-500">{formatDateTime(campaign.createdAt)}</span>
                </div>
              ))}
              {campaigns.length === 0 && (
                <EmptyState
                  icon={<Send />}
                  title="No campaigns yet"
                  description="Import a lead file to begin sending from one of your sender accounts."
                  action={
                    <Button size="sm" variant="primary" onClick={() => onNavigate("import")}>
                      Import leads
                    </Button>
                  }
                />
              )}
            </div>
          )}
        </Card>

        <Card title="Lead files" subtitle="Each file keeps its own assigned SMTP sender." bodyClassName="">
          {loading ? (
            <div className="px-5 py-5">
              <SkeletonLines rows={4} />
            </div>
          ) : (
            <div className="divide-y divide-zinc-100">
              {lists.slice(0, 5).map((list) => (
                <div key={list.id} className="px-5 py-3 transition-colors duration-150 hover:bg-zinc-50/70">
                  <div className="flex items-center justify-between gap-3">
                    <p className="truncate text-sm font-medium text-zinc-900">{list.fileName}</p>
                    <span className="shrink-0 text-xs tabular-nums text-zinc-500">{formatNumber(list.total)} leads</span>
                  </div>
                  <p className="mt-1 text-xs text-zinc-500">{list.assignedSenderId ? "Sender assigned" : "Sender needs assignment"}</p>
                </div>
              ))}
              {lists.length === 0 && (
                <EmptyState
                  icon={<FileUp />}
                  title="No lead files imported"
                  description="Import an XLSX or CSV file to start building your outreach pipeline."
                  action={
                    <Button size="sm" variant="primary" onClick={() => onNavigate("import")}>
                      Import leads
                    </Button>
                  }
                />
              )}
            </div>
          )}
        </Card>
      </section>
    </div>
  );
}

/** A heading above a group of cards. */
function SectionHeading({ title, description }: { title: string; description?: ReactNode }) {
  return (
    <div>
      <h3 className="text-sm font-semibold tracking-tight text-zinc-900">{title}</h3>
      {description && <p className="mt-0.5 text-xs text-zinc-500">{description}</p>}
    </div>
  );
}

/** Of the leads that got the initial email, e.g. "12% of emailed leads". */
function share(value: number, stats: LeadStats) {
  return stats.totals.emailed ? `${Math.round((value / stats.totals.emailed) * 100)}% of emailed leads` : "No emails sent yet";
}

/** Replied, won and lost, then how many leads each follow-up has reached. */
function LeadResults({ stats, loading }: { stats: LeadStats | null; loading: boolean }) {
  const value = (n: number | undefined) => (stats && n !== undefined ? formatNumber(n) : "—");
  const detail = (n: number | undefined) => (stats && n !== undefined ? share(n, stats) : "Loading…");
  return (
    <>
      <section className="space-y-3">
        <SectionHeading title="Replies & results" description="How the leads that were emailed have responded so far." />
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {loading ? (
            <SkeletonStats count={4} />
          ) : (
            <>
              <StatCard icon={<Reply />} tone="indigo" label="Replied" value={value(stats?.totals.replied)} detail={detail(stats?.totals.replied)} />
              <StatCard icon={<Trophy />} tone="emerald" label="Won" value={value(stats?.totals.won)} detail={detail(stats?.totals.won)} />
              <StatCard icon={<XCircle />} tone="rose" label="Lost" value={value(stats?.totals.lost)} detail={detail(stats?.totals.lost)} />
              <StatCard icon={<ThumbsDown />} tone="neutral" label="Not interested" value={value(stats?.totals.notInterested)} detail={detail(stats?.totals.notInterested)} />
            </>
          )}
        </div>
      </section>
      <section className="space-y-3">
        <SectionHeading title="Follow-ups sent" description="Leads reached by each follow-up of the sequence." />
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
          {loading ? (
            <SkeletonStats count={5} />
          ) : (
            CAMPAIGN_STEPS.slice(1).map((step) => {
              const sent = stats?.steps.find((s) => s.step === step)?.sent;
              return <StatCard key={step} label={stepLabel(step)} value={value(sent)} detail={detail(sent)} />;
            })
          )}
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
      <Card
        title={`Emails sent, last ${CHART_DAYS} days`}
        subtitle={`${formatNumber(sentInWindow)} emails in total, per day and split by initial email and follow-up.`}
        actions={
          <div className="flex flex-wrap items-center gap-4">
            <Legend series={DAILY_SERIES} />
            <Button size="sm" variant="ghost" onClick={() => setTable((shown) => !shown)} aria-pressed={table}>
              {table ? "Show chart" : "Show table"}
            </Button>
          </div>
        }
        bodyClassName="px-5 py-5"
      >
        {table ? (
          <div className="max-h-72 overflow-auto rounded-lg border border-zinc-200">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 bg-zinc-50/95 text-xs font-medium tracking-wide text-zinc-500 uppercase backdrop-blur">
                <tr>
                  <th className="px-3 py-2.5 font-medium">Day</th>
                  <th className="px-3 py-2.5 text-right font-medium">Initial emails</th>
                  <th className="px-3 py-2.5 text-right font-medium">Follow-ups</th>
                  <th className="px-3 py-2.5 text-right font-medium">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 tabular-nums">
                {[...stats.daily].reverse().map((day) => (
                  <tr key={day.date} className="transition-colors duration-150 hover:bg-zinc-50/70">
                    <td className="px-3 py-2 text-zinc-700">{formatDay(day.date)}</td>
                    <td className="px-3 py-2 text-right text-zinc-700">{formatNumber(day.initial)}</td>
                    <td className="px-3 py-2 text-right text-zinc-700">{formatNumber(day.followups)}</td>
                    <td className="px-3 py-2 text-right font-medium text-zinc-900">{formatNumber(day.initial + day.followups)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : sentInWindow === 0 ? (
          <EmptyState icon={<BarChart3 />} title="No sending activity" description={`No emails were sent in the last ${CHART_DAYS} days.`} />
        ) : (
          <StackedColumns data={stats.daily} series={DAILY_SERIES} label={`Emails sent per day, last ${CHART_DAYS} days`} />
        )}
      </Card>

      <section className="grid gap-5 lg:grid-cols-2">
        <Card
          title="Leads reached at each step"
          subtitle="How many leads got each email of the sequence, and the share of emailed leads."
          bodyClassName="px-4 py-4"
        >
          <HorizontalBars
            rows={stats.steps.map((step) => ({ label: stepLabel(step.step), value: step.sent }))}
            color={SERIES_COLORS[0]}
            base={emailed || undefined}
            baseLabel="emailed leads"
          />
        </Card>
        <Card
          title="Replies & outcomes"
          subtitle="As marked on the Leads page, with the share of emailed leads."
          actions={
            <Button size="sm" variant="ghost" onClick={() => onNavigate("leads")}>
              View leads
            </Button>
          }
          bodyClassName="px-4 py-4"
        >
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
        </Card>
      </section>
    </>
  );
}

/** Stands in for the three chart panels while the stats load. */
function ChartsSkeleton() {
  return (
    <>
      <div className={cx(surface, "overflow-hidden")}>
        <div className="space-y-2 border-b border-zinc-100 px-5 py-4">
          <Skeleton className="h-3.5 w-52" />
          <Skeleton className="h-2.5 w-72" />
        </div>
        <div className="px-5 py-5">
          <Skeleton className="h-50 w-full" />
        </div>
      </div>
      <section className="grid gap-5 lg:grid-cols-2">
        {[0, 1].map((panel) => (
          <div key={panel} className={cx(surface, "overflow-hidden")}>
            <div className="space-y-2 border-b border-zinc-100 px-5 py-4">
              <Skeleton className="h-3.5 w-44" />
              <Skeleton className="h-2.5 w-64" />
            </div>
            <div className="px-5 py-5">
              <SkeletonLines rows={4} />
            </div>
          </div>
        ))}
      </section>
    </>
  );
}
