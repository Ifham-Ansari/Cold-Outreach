"use client";

import dynamic from "next/dynamic";
import { useSyncExternalStore } from "react";
import { hasAccessToken, subscribeToAuth } from "@/lib/api";
import { Login } from "./login";

const loading = <div className="p-10 text-center text-sm text-zinc-500">Loading…</div>;

// Rendered only in the browser: the dashboard reads the saved draft from
// localStorage while initializing, and talks to the API from the client.
const Dashboard = dynamic(() => import("./dashboard"), { ssr: false, loading: () => loading });

export function DashboardLoader() {
  // The token lives in localStorage, which the server can't read. The server
  // snapshot (null) renders "Loading…" so hydration matches, then the browser
  // shows the right screen and switches whenever the user signs in or out.
  const authenticated = useSyncExternalStore(subscribeToAuth, hasAccessToken, () => null);
  if (authenticated === null) return loading;
  return authenticated ? <Dashboard /> : <Login />;
}
