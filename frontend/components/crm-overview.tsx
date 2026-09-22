"use client";

import { useEffect, useState } from "react";
import { BarChart3, CheckCircle2, Clock3, Mail, Send, Users } from "lucide-react";
import { api, errorText, type Campaign, type ListSummary } from "@/lib/api";
import { formatDateTime, formatNumber } from "@/lib/format";
import { Alert, Badge, Button } from "./ui";

export function CrmOverview({ onNavigate }: { onNavigate: (view: "import" | "campaigns" | "history") => void }) {
  const [lists, setLists] = useState<ListSummary[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api.contacts.list(), api.campaigns.list()])
      .then(([nextLists, nextCampaigns]) => {
        setLists(nextLists);
        setCampaigns(nextCampaigns);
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

function Metric({ icon, label, value, detail, tone }: { icon: React.ReactNode; label: string; value: string; detail: string; tone: "indigo" | "emerald" | "amber" | "rose" }) {
  const tones = { indigo: "bg-indigo-50 text-indigo-700", emerald: "bg-emerald-50 text-emerald-700", amber: "bg-amber-50 text-amber-700", rose: "bg-rose-50 text-rose-700" };
  return <div className="border border-zinc-200 bg-white p-4"><div className="flex items-center justify-between"><span className={`flex size-9 items-center justify-center ${tones[tone]}`}>{icon}</span><BarChart3 className="size-4 text-zinc-300" /></div><p className="mt-4 text-2xl font-semibold tabular-nums text-zinc-950">{value}</p><p className="mt-1 text-sm font-medium text-zinc-700">{label}</p><p className="mt-1 text-xs text-zinc-500">{detail}</p></div>;
}

function Empty({ text }: { text: string }) {
  return <div className="px-5 py-10 text-center text-sm text-zinc-500"><CheckCircle2 className="mx-auto mb-2 size-5 text-zinc-300" />{text}</div>;
}
