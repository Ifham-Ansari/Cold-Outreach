"use client";

import { useEffect, useState } from "react";
import { Mail } from "lucide-react";
import { api, errorText, type OutreachIndex } from "@/lib/api";
import { formatCountdown, formatNumber } from "@/lib/format";
import { stepLabel, useServerNow } from "@/lib/sequence";
import { Alert, Badge, Button, SenderName } from "./ui";

/** Every outreach email with where its campaign stands. Each opens that email's own page. */
export function OutreachEmails({ onOpen, onAddSender }: { onOpen: (accountId: string) => void; onAddSender: () => void }) {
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

  return (
    <div className="space-y-6">
      <section>
        <p className="text-xs font-semibold uppercase tracking-[0.14em] text-indigo-700">Outreach</p>
        <h2 className="mt-1 text-2xl font-semibold text-zinc-950">Outreach emails</h2>
        <p className="mt-1 text-sm text-zinc-500">Each email has its own page with its initial email, five follow-ups and the lead files assigned to it.</p>
      </section>
      {error && <Alert tone="danger">{error}</Alert>}
      {data && data.accounts.length === 0 && (
        <div className="border border-zinc-200 bg-white px-5 py-12 text-center text-sm text-zinc-500">
          <Mail className="mx-auto mb-2 size-5 text-zinc-300" />
          No outreach emails yet.
          <div className="mt-3">
            <Button variant="primary" onClick={onAddSender}>
              Add a sender account
            </Button>
          </div>
        </div>
      )}
      <section className="grid gap-3 lg:grid-cols-2">
        {data?.accounts.map(({ account, fileCount, sending, overview, steps }) => {
          const ready = steps.filter((step) => step.step !== "initial" && step.ready > 0);
          return (
            <div key={account.id} className="flex flex-col border border-zinc-200 bg-white p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <SenderName account={account} />
                  <p className="mt-0.5 text-xs text-zinc-500">
                    {formatNumber(fileCount)} lead file{fileCount === 1 ? "" : "s"} · {formatNumber(overview.totalLeads)} leads · {formatNumber(overview.contacted)} contacted
                  </p>
                </div>
                <Button size="sm" variant="primary" onClick={() => onOpen(account.id)}>
                  Open
                </Button>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-zinc-600">
                <span>
                  Stage: <b className="text-zinc-800">{overview.currentStep ? stepLabel(overview.currentStep) : "Not started"}</b>
                </span>
                {sending && <Badge tone="info">SENDING</Badge>}
                {ready.map((step) => (
                  <Badge key={step.step} tone="info">
                    {step.label} READY · {formatNumber(step.ready)}
                  </Badge>
                ))}
                {!ready.length && overview.nextStep && overview.nextStep !== "initial" && overview.nextDueAt && (
                  <Badge tone="warning">
                    {stepLabel(overview.nextStep)} in {formatCountdown(overview.nextDueAt, now)}
                  </Badge>
                )}
                {overview.status === "completed" && <Badge tone="success">COMPLETED</Badge>}
              </div>
            </div>
          );
        })}
      </section>
    </div>
  );
}
