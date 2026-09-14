"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import { hasAccessToken } from "@/lib/api";
import { Login } from "./login";

// Rendered only in the browser: the dashboard reads the saved draft from
// localStorage while initializing, and talks to the API from the client.
const Dashboard = dynamic(() => import("./dashboard"), {
  ssr: false,
  loading: () => <div className="p-10 text-center text-sm text-zinc-500">Loading…</div>,
});

export function DashboardLoader() {
  const [authenticated, setAuthenticated] = useState(hasAccessToken);
  return authenticated ? <Dashboard /> : <Login onAuthenticated={() => setAuthenticated(true)} />;
}
