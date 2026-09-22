"use client";

import { useEffect, useState } from "react";
import { Mail } from "lucide-react";
import { api, errorText, type OutreachIndex } from "@/lib/api";
import { formatCountdown, formatNumber } from "@/lib/format";
import { stepLabel, useServerNow } from "@/lib/sequence";
import { Alert, Badge, Button, cx, EmptyState, PageHeader, SenderName, Skeleton, surface, surfaceHover } from "./ui";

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
    <div className="animate-fade-up space-y-6">
      <PageHeader
        eyebrow="Outreach"
        title="Outreach emails"
        description="Each email has its own page with its initial email, five follow-ups and the lead files assigned to it."
      />
      {error && <Alert tone="danger">{error}</Alert>}
      {!data && !error && (
        <section className="grid gap-4 lg:grid-cols-2">
          {[0, 1, 2, 3].map((card) => (
            <div key={card} className={cx(surface, "p-4")}>
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-2">
                  <Skeleton className="h-3.5 w-40" />
                  <Skeleton className="h-2.5 w-56" />
                </div>
                <Skeleton className="h-8 w-16 rounded-lg" />
              </div>
              <Skeleton className="mt-4 h-5 w-48 rounded-full" />
            </div>
          ))}
        </section>
      )}
      {data && data.accounts.length === 0 && (
        <div className={surface}>
          <EmptyState
            icon={<Mail />}
            title="No outreach emails yet"
            description="Connect a sender account and its initial email, follow-ups and lead files appear here."
            action={
              <Button variant="primary" onClick={onAddSender}>
                Add a sender account
              </Button>
            }
          />
        </div>
      )}
      <section className="grid gap-4 lg:grid-cols-2">
        {data?.accounts.map(({ account, fileCount, sending, overview, steps }) => {
          const ready = steps.filter((step) => step.step !== "initial" && step.ready > 0);
          return (
            <div key={account.id} className={cx(surface, surfaceHover, "flex flex-col p-4")}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <SenderName account={account} />
                  <p className="mt-1 text-xs leading-5 text-zinc-500">
                    {formatNumber(fileCount)} lead file{fileCount === 1 ? "" : "s"} · {formatNumber(overview.totalLeads)} leads · {formatNumber(overview.contacted)} contacted
                  </p>
                </div>
                <Button size="sm" variant="primary" onClick={() => onOpen(account.id)}>
                  Open
                </Button>
              </div>
              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-zinc-100 pt-3 text-xs text-zinc-600">
                <span>
                  Stage: <b className="font-semibold text-zinc-800">{overview.currentStep ? stepLabel(overview.currentStep) : "Not started"}</b>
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
