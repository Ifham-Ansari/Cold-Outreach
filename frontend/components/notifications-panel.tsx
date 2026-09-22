"use client";

import { useEffect, useState } from "react";
import { Bell, BellRing, CalendarClock, MailCheck } from "lucide-react";
import { api, errorText, type CampaignStep, type OutreachIndex } from "@/lib/api";
import { formatCountdown, formatDateTime, formatNumber, senderLabel } from "@/lib/format";
import { useServerNow } from "@/lib/sequence";
import { Alert, Badge, Button, SenderName } from "./ui";

/** Follow-ups that are ready to send, and the ones coming up, across every outreach email. */
export function NotificationsPanel({ onOpenAccount }: { onOpenAccount: (accountId: string, review?: CampaignStep) => void }) {
  const [data, setData] = useState<OutreachIndex | null>(null);
  const [error, setError] = useState<string | null>(null);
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

  return (
    <div className="space-y-6">
      <section className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-indigo-700">Sequence activity</p>
          <h2 className="mt-1 text-2xl font-semibold text-zinc-950">Follow-up notifications</h2>
          <p className="mt-1 text-sm text-zinc-500">Follow-ups are never sent automatically. When one is due, review and send it from its outreach email.</p>
        </div>
        <div className="flex items-center gap-2 border border-zinc-200 bg-white px-3 py-2 text-sm">
          <Bell className="size-4 text-indigo-600" />
          <span>
            <b>{ready.length}</b> ready
          </span>
        </div>
      </section>
      {error && <Alert tone="danger">{error}</Alert>}

      <section className="space-y-2">
        {ready.map(({ account, step, sending }) => (
          <div key={`${account.id}-${step.step}`} className="flex flex-wrap items-center gap-3 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3">
            <BellRing className="size-5 shrink-0 text-indigo-600" />
            <div className="min-w-48 flex-1">
              <p className="text-sm font-medium text-indigo-950">
                {step.label} is ready to send for {formatNumber(step.ready)} lead{step.ready === 1 ? "" : "s"}.
              </p>
              <p className="text-xs text-indigo-800/80">{senderLabel(account)}</p>
            </div>
            <Button variant="primary" onClick={() => onOpenAccount(account.id, step.step)} disabled={sending} title={sending ? "This email is sending a campaign right now." : undefined}>
              Review & Send {step.label}
            </Button>
          </div>
        ))}
        {data && ready.length === 0 && (
          <div className="border border-zinc-200 bg-white px-5 py-10 text-center text-sm text-zinc-500">
            <MailCheck className="mx-auto mb-2 size-5 text-zinc-300" />
            No follow-ups are ready right now.
          </div>
        )}
      </section>

      <section className="border border-zinc-200 bg-white">
        <div className="flex items-center justify-between border-b border-zinc-100 px-5 py-4">
          <div>
            <h3 className="text-sm font-semibold text-zinc-900">Coming up</h3>
            <p className="mt-0.5 text-xs text-zinc-500">Follow-ups waiting for their interval to pass.</p>
          </div>
          <CalendarClock className="size-5 text-zinc-400" />
        </div>
        <div className="overflow-auto">
          <table className="w-full min-w-180 text-left text-sm">
            <thead className="bg-zinc-50 text-xs uppercase tracking-wide text-zinc-500">
              <tr>
                <th className="px-5 py-3 font-medium">Outreach email</th>
                <th className="px-4 py-3 font-medium">Step</th>
                <th className="px-4 py-3 text-right font-medium">Leads waiting</th>
                <th className="px-4 py-3 font-medium">Next ready</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {upcoming.map(({ account, step }) => (
                <tr key={`${account.id}-${step.step}`}>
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
                  <td colSpan={5} className="px-5 py-10 text-center text-zinc-500">
                    Nothing scheduled. Follow-ups are scheduled when an initial email or follow-up is sent.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
