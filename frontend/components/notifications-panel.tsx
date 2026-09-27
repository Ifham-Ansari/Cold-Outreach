"use client";

import { useEffect, useState } from "react";
import { Bell, BellRing, CalendarClock, MailCheck } from "lucide-react";
import { api, errorText, type CampaignStep, type OutreachIndex } from "@/lib/api";
import { formatCountdown, formatDateTime, formatNumber, senderLabel } from "@/lib/format";
import { useServerNow } from "@/lib/sequence";
import { Alert, Badge, Button, Card, cx, EmptyState, PageHeader, SenderName, Skeleton, SkeletonRows, surface } from "./ui";

const UPCOMING_PAGE_SIZE = 25;

/** Follow-ups that are ready to send, and the ones coming up, across every outreach email. */
export function NotificationsPanel({ onOpenAccount }: { onOpenAccount: (accountId: string, review?: CampaignStep) => void }) {
  const [data, setData] = useState<OutreachIndex | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [upcomingPage, setUpcomingPage] = useState(1);
  const [now, syncClock] = useServerNow();

  useEffect(() => {
    api.outreach
      .index()
      .then((next) => {
        syncClock(next.now);
        setData(next);
      })
      .catch((err) => setError(errorText(err)));
  }, [syncClock]);

  const followups = (data?.accounts ?? []).flatMap(({ account, steps, sending }) =>
    steps.filter((step) => step.step !== "initial").map((step) => ({ account, step, sending })),
  );
  const ready = followups.filter(({ step }) => step.ready > 0);
  const upcoming = followups
    .filter(({ step }) => step.waiting > 0 && step.nextDueAt)
    .sort((a, b) => a.step.nextDueAt!.localeCompare(b.step.nextDueAt!));
  const upcomingTotalPages = Math.max(1, Math.ceil(upcoming.length / UPCOMING_PAGE_SIZE));
  const currentUpcomingPage = Math.min(upcomingPage, upcomingTotalPages);
  const upcomingFrom = upcoming.length ? (currentUpcomingPage - 1) * UPCOMING_PAGE_SIZE + 1 : 0;
  const upcomingTo = Math.min(currentUpcomingPage * UPCOMING_PAGE_SIZE, upcoming.length);
  const visibleUpcoming = upcoming.slice(upcomingFrom - 1, upcomingTo);

  return (
    <div className="animate-fade-up space-y-6">
      <PageHeader
        eyebrow="Sequence activity"
        title="Follow-up notifications"
        description="Follow-ups are never sent automatically. When one is due, review and send it from its outreach email."
        actions={
          <div className={cx(surface, "flex items-center gap-2 px-3.5 py-2 text-sm")}>
            <Bell className="size-4 text-indigo-600" aria-hidden />
            <span className="text-zinc-600">
              <b className="font-semibold tabular-nums text-zinc-900">{ready.length}</b> ready
            </span>
          </div>
        }
      />
      {error && <Alert tone="danger">{error}</Alert>}

      <section className="space-y-3">
        {!data && !error && [0, 1].map((row) => <Skeleton key={row} className="h-20 w-full rounded-xl" />)}
        {ready.map(({ account, step, sending }) => (
          <div
            key={`${account.id}-${step.step}`}
            className="flex flex-wrap items-center gap-3 rounded-xl border border-indigo-200/80 bg-linear-to-r from-indigo-50 to-violet-50/60 px-4 py-3.5 shadow-card transition-shadow duration-200 ease-out-soft hover:shadow-card-hover"
          >
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-white text-indigo-600 shadow-xs ring-1 ring-indigo-600/10 ring-inset">
              <BellRing className="size-4.5" />
            </span>
            <div className="min-w-48 flex-1">
              <p className="text-sm font-medium text-indigo-950">
                {step.label} is ready to send for {formatNumber(step.ready)} lead{step.ready === 1 ? "" : "s"}.
              </p>
              <p className="mt-0.5 text-xs text-indigo-800/80">{senderLabel(account)}</p>
            </div>
            <Button variant="primary" onClick={() => onOpenAccount(account.id, step.step)} disabled={sending} title={sending ? "This email is sending a campaign right now." : undefined}>
              Review & Send {step.label}
            </Button>
          </div>
        ))}
        {data && ready.length === 0 && (
          <div className={surface}>
            <EmptyState icon={<MailCheck />} title="Nothing to send right now" description="No follow-ups are ready. They appear here as soon as a lead's interval has passed." />
          </div>
        )}
      </section>

      <Card
        title="Coming up"
        subtitle="Follow-ups waiting for their interval to pass."
        actions={<CalendarClock className="size-5 text-zinc-400" aria-hidden />}
        bodyClassName=""
      >
        <div className="overflow-auto">
          <table className="w-full min-w-180 text-left text-sm">
            <thead className="bg-zinc-50/80 text-xs font-medium tracking-wide text-zinc-500 uppercase">
              <tr>
                <th className="px-5 py-3 font-medium">Outreach email</th>
                <th className="px-4 py-3 font-medium">Step</th>
                <th className="px-4 py-3 text-right font-medium">Leads waiting</th>
                <th className="px-4 py-3 font-medium">Next ready</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {!data && !error && <SkeletonRows rows={4} columns={5} />}
              {visibleUpcoming.map(({ account, step }) => (
                <tr key={`${account.id}-${step.step}`} className="transition-colors duration-150 hover:bg-zinc-50/70">
                  <td className="px-5 py-3">
                    <SenderName account={account} />
                  </td>
                  <td className="px-4 py-3">
                    <Badge tone="warning">{step.label}</Badge>
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-zinc-700">{formatNumber(step.waiting)}</td>
                  <td className="px-4 py-3 text-zinc-600">
                    in {formatCountdown(step.nextDueAt!, now)} <span className="text-xs text-zinc-400">({formatDateTime(step.nextDueAt!)})</span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <Button size="sm" variant="ghost" onClick={() => onOpenAccount(account.id)}>
                      Open
                    </Button>
                  </td>
                </tr>
              ))}
              {data && upcoming.length === 0 && (
                <tr>
                  <td colSpan={5} className="p-0">
                    <EmptyState
                      icon={<CalendarClock />}
                      title="Nothing scheduled"
                      description="Follow-ups are scheduled when an initial email or follow-up is sent."
                    />
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {data && upcoming.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 px-5 py-3 text-sm text-zinc-600">
            <span>
              Showing {formatNumber(upcomingFrom)}–{formatNumber(upcomingTo)} of {formatNumber(upcoming.length)} follow-ups
            </span>
            <div className="flex items-center gap-2">
              <Button size="sm" disabled={currentUpcomingPage <= 1} onClick={() => setUpcomingPage(currentUpcomingPage - 1)}>
                ← Prev
              </Button>
              <select
                value={currentUpcomingPage}
                onChange={(event) => setUpcomingPage(Number(event.target.value))}
                className="select-field rounded-lg border border-zinc-200 bg-white py-1.5 pr-6 pl-2 text-xs font-medium text-zinc-700 shadow-xs"
                aria-label="Coming up page"
              >
                {Array.from({ length: upcomingTotalPages }, (_, index) => (
                  <option key={index + 1} value={index + 1}>
                    Page {index + 1} of {upcomingTotalPages}
                  </option>
                ))}
              </select>
              <Button size="sm" disabled={currentUpcomingPage >= upcomingTotalPages} onClick={() => setUpcomingPage(currentUpcomingPage + 1)}>
                Next →
              </Button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
