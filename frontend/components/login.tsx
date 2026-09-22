"use client";

import { FormEvent, useState } from "react";
import { api, errorText, setAccessToken } from "@/lib/api";
import { Alert, Button, Field, Input } from "./ui";

export function Login() {
  const [username, setUsername] = useState("ifham ansari");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const { token } = await api.auth.login(username, password);
      setAccessToken(token); // DashboardLoader is subscribed and swaps in the dashboard.
    } catch (err) {
      setError(errorText(err));
      setSubmitting(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-12">
      <div className="w-full max-w-sm animate-fade-up">
        <div className="mb-7 flex flex-col items-center text-center">
          <span className="flex size-12 items-center justify-center rounded-2xl bg-linear-to-br from-indigo-500 to-violet-600 text-base font-bold tracking-tight text-white shadow-brand">
            CO
          </span>
          <h1 className="mt-4 text-xl font-semibold tracking-tight text-zinc-950">Cold Outreach</h1>
          <p className="mt-1 text-sm text-zinc-500">Sign in to continue to your outbound workspace.</p>
        </div>
        <form onSubmit={submit} className="space-y-5 rounded-2xl border border-zinc-200/80 bg-white p-6 shadow-card">
          <Field label="Username">
            <Input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" required />
          </Field>
          <Field label="Password">
            <Input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required />
          </Field>
          {error && <Alert tone="danger">{error}</Alert>}
          <Button type="submit" variant="primary" busy={submitting} className="w-full py-2.5">
            {submitting ? "Signing in..." : "Sign in"}
          </Button>
        </form>
      </div>
    </main>
  );
}
