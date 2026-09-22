"use client";

import dynamic from "next/dynamic";
import { useSyncExternalStore } from "react";
import { hasAccessToken, subscribeToAuth } from "@/lib/api";
import { Login } from "./login";
import { Spinner } from "./ui";

const loading = (
  <div className="flex min-h-screen flex-col items-center justify-center gap-4">
    <span className="flex size-12 items-center justify-center rounded-2xl bg-linear-to-br from-indigo-500 to-violet-600 text-base font-bold tracking-tight text-white shadow-brand">
      CO
    </span>
    <span className="flex items-center gap-2 text-sm text-zinc-500">
      <Spinner className="size-3.5 text-indigo-500" />
      Loading…
    </span>
  </div>
);

// Rendered only in the browser: the dashboard reads the page from the URL hash
// while initializing, and talks to the API from the client.
const Dashboard = dynamic(() => import("./dashboard"), { ssr: false, loading: () => loading });

export function DashboardLoader() {
  // The token lives in sessionStorage, which the server can't read. The server
  // snapshot (null) renders "Loading…" so hydration matches, then the browser
  // shows the right screen and switches whenever the user signs in or out.
  const authenticated = useSyncExternalStore(subscribeToAuth, hasAccessToken, () => null);
  if (authenticated === null) return loading;
  return authenticated ? <Dashboard /> : <Login />;
}
