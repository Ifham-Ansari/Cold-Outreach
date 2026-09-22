"use client";

import { useEffect, useState, type ReactNode } from "react";
import { MessageCircleReply } from "lucide-react";
import { api, errorText, type Account, type AnalyticsCounts, type LeadAnalytics } from "@/lib/api";
import { formatNumber, senderLabel } from "@/lib/format";
import { stepLabel } from "@/lib/sequence";
import { formatDay, HorizontalBars, Legend, SERIES_COLORS, StackedColumns, type ColumnSeries } from "./charts";
import { Alert, Button, Segmented, Spinner, cx } from "./ui";

/** Loaded once; the sending-activity range picks the last 7, 30 or 90 days of it. */
const MAX_DAYS = 90;
const RANGES = ["7", "30", "90"] as const;
type Range = (typeof RANGES)[number];

const DAILY_SERIES: ColumnSeries<"initial" | "followups">[] = [
  { key: "initial", label: "Initial emails", color: SERIES_COLORS[0] },
  { key: "followups", label: "Follow-ups", color: SERIES_COLORS[1] },
];

/**
 * What happened after a reply, in a fixed color order checked for color-blind
 * separation. The rest (no outcome yet) is gray.
 */
const REPLY_OUTCOMES = [
  { key: "won", label: "Won", color: "#2a78d6" },
  { key: "conversation", label: "Conversation", color: "#eb6834" },
  { key: "lost", label: "Lost", color: "#1baf7a" },
  { key: "outOfCampaign", label: "Out from campaign", color: "#eda100" },
  { key: "noOutcome", label: "No outcome yet", color: "#d4d4d8" },
] as const;

/** "42%", or "—" when there is nothing to divide by. */
function pct(value: number, of: number) {
  return of ? `${Math.round((value / of) * 100)}%` : "—";
}

/** Every number of the dashboard as a count and a percentage, plus replies, sequence, sender and file breakdowns. */
export function AnalyticsPage({ onNavigate }: { onNavigate: (view: "leads" | "import") => void }) {
  const [data, setData] = useState<LeadAnalytics | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [range, setRange] = useState<Range>("30");

  useEffect(() => {
    Promise.all([api.leads.analytics(MAX_DAYS), api.accounts.list()])
      .then(([analytics, accountList]) => {
        setData(analytics);
        setAccounts(accountList);
      })
      .catch((err) => setError(errorText(err)));
  }, []);

  const senderName = (id: string | null) => {
    if (!id) return "No sender";
    const account = accounts.find((a) => a.id === id);
    return account ? senderLabel(account) : "Removed sender";
  };

  return (
    <div className="space-y-6">
      <section>
        <p className="text-xs font-semibold uppercase tracking-[0.14em] text-indigo-700">Insights</p>
        <h2 className="mt-1 text-2xl font-semibold text-zinc-950">Analytics</h2>
        <p className="mt-1 max-w-3xl text-sm text-zinc-500">
          Every number from the dashboard as a count and a percentage, what happened after leads replied, which emails got replies, and results per sender and lead file.
        </p>
      </section>

      {error && <Alert tone="danger">{error}</Alert>}
      {!data && !error && (
        <div className="flex justify-center py-16">
          <Spinner className="size-5 text-indigo-600" />
        </div>
      )}
      {data && data.totals.leads === 0 && (
        <div className="border border-zinc-200 bg-white px-5 py-12 text-center text-sm text-zinc-500">
          No leads yet.{" "}
          <button type="button" className="font-medium text-indigo-700 underline" onClick={() => onNavigate("import")}>
            Import a lead file
          </button>{" "}
          to see analytics.
        </div>
      )}
      {data && data.totals.leads > 0 && (
        <>
          <Overview totals={data.totals} />
          <AfterReply data={data} onNavigate={onNavigate} />
          <section className="grid gap-5 lg:grid-cols-2">
            <Card title="From lead to won" subtitle="Each stage as a count and the share of the stage before it.">
              <HorizontalBars
                rows={[
                  { label: "Leads", value: data.totals.leads, note: "100%" },
                  { label: "Emailed", value: data.totals.emailed, note: `${pct(data.totals.emailed, data.totals.leads)} of leads` },
                  { label: "Replied", value: data.totals.replied, note: `${pct(data.totals.replied, data.totals.emailed)} of emailed` },
                  { label: "Won", value: data.totals.won, note: `${pct(data.totals.won, data.totals.replied)} of replied` },
                ]}
                color={SERIES_COLORS[0]}
              />
            </Card>
            <Card title="Which email got the reply" subtitle="Replies by the last email the lead had been sent, and their share of all replies.">
              {data.afterReply.replied === 0 ? (
                <p className="px-1 py-6 text-center text-sm text-zinc-500">No replies yet.</p>
              ) : (
                <HorizontalBars
                  rows={data.repliesByLastStep
                    .filter((r) => r.step !== "none" || r.replied > 0)
                    .map((r) => ({ label: r.step === "none" ? "Before any email" : stepLabel(r.step), value: r.replied }))}
                  color={SERIES_COLORS[0]}
                  base={data.afterReply.replied}
                  baseLabel="replies"
                />
              )}
            </Card>
          </section>
          <SequenceTable data={data} />
          <SendingActivity data={data} range={range} onRangeChange={setRange} />
          <BreakdownTable
            title="By sender"
            subtitle="Each sender's leads and results. Emailed is a share of leads; replies and outcomes are shares of emailed leads."
            firstColumn="Sender"
            rows={data.bySender.map((s) => ({ key: s.senderId ?? "none", name: senderName(s.senderId), detail: `${formatNumber(s.files)} lead file${s.files === 1 ? "" : "s"}`, counts: s }))}
          />
          <BreakdownTable
            title="By lead file"
            subtitle="Each file's leads and results, newest file first."
            firstColumn="Lead file"
            rows={data.byFile.map((f) => ({ key: f.listId, name: f.fileName, detail: senderName(f.senderId), counts: f }))}
          />
        </>
      )}
    </div>
  );
}

function Card({ title, subtitle, actions, children }: { title: string; subtitle: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="border border-zinc-200 bg-white">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-100 px-5 py-4">
        <div>
          <h3 className="text-sm font-semibold text-zinc-900">{title}</h3>
          <p className="mt-0.5 text-xs text-zinc-500">{subtitle}</p>
        </div>
        {actions}
      </div>
      <div className="px-4 py-4">{children}</div>
    </section>
  );
}

function Stat({ label, value, percent, basis }: { label: string; value: number; percent?: string; basis?: string }) {
  return (
    <div className="border border-zinc-200 bg-white p-4">
      <p className="text-sm font-medium text-zinc-700">{label}</p>
      <p className="mt-2 text-2xl font-semibold text-zinc-950">{formatNumber(value)}</p>
      <p className="mt-1 text-xs text-zinc-500">
        {percent && <b className="font-semibold text-zinc-800">{percent}</b>} {basis}
      </p>
    </div>
  );
}

function Overview({ totals: t }: { totals: AnalyticsCounts }) {
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold text-zinc-900">Overview</h3>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <Stat label="Imported leads" value={t.leads} percent={pct(t.invalid, t.leads)} basis="without a valid email" />
        <Stat label="Emailed" value={t.emailed} percent={pct(t.emailed, t.leads)} basis="of leads" />
        <Stat label="Emails sent" value={t.emailsSent} percent={pct(t.followupsSent, t.emailsSent)} basis="were follow-ups" />
        <Stat label="Failed sends" value={t.failed} percent={pct(t.failed, t.emailsSent + t.failed)} basis="of send attempts" />
        <Stat label="Replied" value={t.replied} percent={pct(t.replied, t.emailed)} basis="of emailed leads" />
        <Stat label="Won" value={t.won} percent={pct(t.won, t.emailed)} basis="of emailed leads" />
        <Stat label="Conversation" value={t.conversation} percent={pct(t.conversation, t.emailed)} basis="of emailed leads" />
        <Stat label="Lost" value={t.lost} percent={pct(t.lost, t.emailed)} basis="of emailed leads" />
        <Stat label="Unsubscribed" value={t.unsubscribed} percent={pct(t.unsubscribed, t.emailed)} basis="of emailed leads" />
        <Stat label="Out from campaign" value={t.outOfCampaign} percent={pct(t.outOfCampaign, t.leads)} basis="of leads" />
      </div>
    </section>
  );
}

/** How many leads replied, then what happened to them: won, in conversation, lost. */
function AfterReply({ data, onNavigate }: { data: LeadAnalytics; onNavigate: (view: "leads") => void }) {
  const r = data.afterReply;
  const parts = REPLY_OUTCOMES.filter((o) => o.key !== "outOfCampaign" || r.outOfCampaign > 0).map((o) => ({ ...o, value: r[o.key] }));
  const shown = parts.filter((p) => p.value > 0);
  return (
    <Card
      title="After a reply"
      subtitle="The leads marked Replied, and what happened with them. Shares are of the leads that replied."
      actions={
        <Button size="sm" variant="ghost" onClick={() => onNavigate("leads")}>
          View leads
        </Button>
      }
    >
      <div className="grid gap-5 px-1 md:grid-cols-[13rem_1fr]">
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center bg-indigo-50 text-indigo-700">
            <MessageCircleReply className="size-5" />
          </span>
          <div>
            <p className="text-3xl font-semibold text-zinc-950">{formatNumber(r.replied)}</p>
            <p className="text-sm font-medium text-zinc-700">Replied</p>
            <p className="mt-1 text-xs text-zinc-500">
              <b className="font-semibold text-zinc-800">{pct(r.replied, data.totals.emailed)}</b> reply rate, of {formatNumber(data.totals.emailed)} emailed leads
            </p>
          </div>
        </div>

        {r.replied === 0 ? (
          <p className="self-center text-sm text-zinc-500">No leads are marked Replied yet. Mark replies on the Leads page to see what happens after them.</p>
        ) : (
          <div className="min-w-0 space-y-3">
            <p className="text-sm text-zinc-800">
              Of the {formatNumber(r.replied)} lead{r.replied === 1 ? "" : "s"} that replied:{" "}
              {parts
                .filter((p) => p.key !== "noOutcome")
                .map((p) => `${pct(p.value, r.replied)} ${p.key === "conversation" ? "in conversation" : p.label.toLowerCase()}`)
                .join(", ")}
              {r.noOutcome > 0 && `, and ${pct(r.noOutcome, r.replied)} with no outcome yet`}.
            </p>
            <div className="flex h-6 w-full gap-0.5 overflow-hidden rounded-[4px]" role="img" aria-label={parts.map((p) => `${p.label} ${pct(p.value, r.replied)}`).join(", ")}>
              {shown.map((p) => (
                <div key={p.key} className="h-full" style={{ flexGrow: p.value, backgroundColor: p.color }} title={`${p.label}: ${formatNumber(p.value)} (${pct(p.value, r.replied)})`} />
              ))}
            </div>
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {parts.map((p) => (
                <li key={p.key} className="border-l-2 pl-2.5" style={{ borderColor: p.color }}>
                  <p className="text-xs text-zinc-500">{p.label}</p>
                  <p className="text-lg font-semibold text-zinc-950">
                    {pct(p.value, r.replied)}
                    <span className="ml-1.5 text-sm font-normal text-zinc-500">{formatNumber(p.value)}</span>
                  </p>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      {r.outcomeWithoutReply > 0 && (
        <p className="mt-4 px-1 text-xs text-amber-700">
          {formatNumber(r.outcomeWithoutReply)} lead{r.outcomeWithoutReply === 1 ? " has" : "s have"} an outcome (Won, Conversation or Lost) but {r.outcomeWithoutReply === 1 ? "isn’t" : "aren’t"} marked Replied, so{" "}
          {r.outcomeWithoutReply === 1 ? "it isn’t" : "they aren’t"} counted here. Mark {r.outcomeWithoutReply === 1 ? "it" : "them"} Replied on the Leads page to include {r.outcomeWithoutReply === 1 ? "it" : "them"}.
        </p>
      )}
    </Card>
  );
}

function SequenceTable({ data }: { data: LeadAnalytics }) {
  return (
    <Card title="Email sequence" subtitle="How many leads got each email, the share of emailed leads, how many went on from the step before, and failed sends.">
      <div className="overflow-auto">
        <table className="w-full min-w-150 text-left text-sm">
          <thead className="text-xs uppercase tracking-wide text-zinc-500">
            <tr className="border-b border-zinc-100">
              <th className="px-2 py-2 font-medium">Email</th>
              <th className="px-2 py-2 text-right font-medium">Leads sent</th>
              <th className="px-2 py-2 text-right font-medium">Of emailed leads</th>
              <th className="px-2 py-2 text-right font-medium">Of the step before</th>
              <th className="px-2 py-2 text-right font-medium">Failed</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100 tabular-nums">
            {data.steps.map((step, i) => (
              <tr key={step.step}>
                <td className="px-2 py-2 font-medium text-zinc-900">{stepLabel(step.step)}</td>
                <td className="px-2 py-2 text-right text-zinc-900">{formatNumber(step.sent)}</td>
                <td className="px-2 py-2 text-right text-zinc-700">{pct(step.sent, data.totals.emailed)}</td>
                <td className="px-2 py-2 text-right text-zinc-700">{i === 0 ? <span className="text-zinc-400">—</span> : pct(step.sent, data.steps[i - 1].sent)}</td>
                <td className={cx("px-2 py-2 text-right", step.failed ? "text-red-700" : "text-zinc-400")}>{formatNumber(step.failed)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function SendingActivity({ data, range, onRangeChange }: { data: LeadAnalytics; range: Range; onRangeChange: (range: Range) => void }) {
  const [table, setTable] = useState(false);
  const days = data.daily.slice(-Number(range));
  const initial = days.reduce((sum, d) => sum + d.initial, 0);
  const followups = days.reduce((sum, d) => sum + d.followups, 0);
  const busiest = days.reduce((best, d) => (d.initial + d.followups > best.initial + best.followups ? d : best), days[0]);
  const busiestTotal = busiest.initial + busiest.followups;
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-zinc-900">Sending activity</h3>
        <Segmented value={range} onChange={onRangeChange} options={RANGES.map((value) => ({ value, label: `Last ${value} days` }))} />
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Emails sent" value={initial + followups} basis={`in the last ${range} days`} />
        <Stat label="Initial emails" value={initial} percent={pct(initial, initial + followups)} basis="of emails sent" />
        <Stat label="Follow-ups" value={followups} percent={pct(followups, initial + followups)} basis="of emails sent" />
        <div className="border border-zinc-200 bg-white p-4">
          <p className="text-sm font-medium text-zinc-700">Daily average</p>
          <p className="mt-2 text-2xl font-semibold text-zinc-950">{((initial + followups) / days.length).toFixed(1)}</p>
          <p className="mt-1 text-xs text-zinc-500">{busiestTotal ? `Busiest day ${formatDay(busiest.date)}: ${formatNumber(busiestTotal)}` : "No emails in this range"}</p>
        </div>
      </div>
      <Card
        title={`Emails sent per day, last ${range} days`}
        subtitle="Split by initial email and follow-up. Hover a day, or click the chart and use the arrow keys."
        actions={
          <div className="flex flex-wrap items-center gap-4">
            <Legend series={DAILY_SERIES} />
            <Button size="sm" variant="ghost" onClick={() => setTable((shown) => !shown)} aria-pressed={table}>
              {table ? "Show chart" : "Show table"}
            </Button>
          </div>
        }
      >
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
                {[...days].reverse().map((day) => (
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
        ) : initial + followups === 0 ? (
          <p className="px-1 py-10 text-center text-sm text-zinc-500">No emails were sent in the last {range} days.</p>
        ) : (
          <div className="px-1">
            <StackedColumns key={range} data={days} series={DAILY_SERIES} label={`Emails sent per day, last ${range} days`} />
          </div>
        )}
      </Card>
    </section>
  );
}

/** A count with its share underneath, in a table cell. */
function Cell({ value, of }: { value: number; of?: number }) {
  return (
    <td className="px-2 py-2 text-right align-top">
      <span className="text-zinc-900">{formatNumber(value)}</span>
      {of !== undefined && <span className="block text-xs text-zinc-500">{pct(value, of)}</span>}
    </td>
  );
}

function BreakdownTable({
  title,
  subtitle,
  firstColumn,
  rows,
}: {
  title: string;
  subtitle: string;
  firstColumn: string;
  rows: { key: string; name: string; detail: string; counts: AnalyticsCounts }[];
}) {
  return (
    <Card title={title} subtitle={subtitle}>
      <div className="overflow-auto">
        <table className="w-full min-w-200 text-left text-sm">
          <thead className="text-xs uppercase tracking-wide text-zinc-500">
            <tr className="border-b border-zinc-100">
              <th className="px-2 py-2 font-medium">{firstColumn}</th>
              <th className="px-2 py-2 text-right font-medium">Leads</th>
              <th className="px-2 py-2 text-right font-medium">Emailed</th>
              <th className="px-2 py-2 text-right font-medium">Follow-ups sent</th>
              <th className="px-2 py-2 text-right font-medium">Replied</th>
              <th className="px-2 py-2 text-right font-medium">Won</th>
              <th className="px-2 py-2 text-right font-medium">Conversation</th>
              <th className="px-2 py-2 text-right font-medium">Lost</th>
              <th className="px-2 py-2 text-right font-medium">Failed</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100 tabular-nums">
            {rows.map(({ key, name, detail, counts: c }) => (
              <tr key={key}>
                <td className="max-w-64 px-2 py-2 align-top">
                  <p className="truncate font-medium text-zinc-900" title={name}>
                    {name}
                  </p>
                  <p className="truncate text-xs text-zinc-500" title={detail}>
                    {detail}
                  </p>
                </td>
                <Cell value={c.leads} />
                <Cell value={c.emailed} of={c.leads} />
                <Cell value={c.followupsSent} />
                <Cell value={c.replied} of={c.emailed} />
                <Cell value={c.won} of={c.emailed} />
                <Cell value={c.conversation} of={c.emailed} />
                <Cell value={c.lost} of={c.emailed} />
                <Cell value={c.failed} />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
