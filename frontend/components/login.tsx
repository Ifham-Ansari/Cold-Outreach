"use client";

import { FormEvent, useState } from "react";
import { api, errorText, setAccessToken } from "@/lib/api";

export function Login({ onAuthenticated }: { onAuthenticated: () => void }) {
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
      setAccessToken(token);
      onAuthenticated();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-zinc-100 px-4">
      <form onSubmit={submit} className="w-full max-w-sm space-y-5 rounded-lg border border-zinc-200 bg-white p-6 shadow-sm">
        <div>
          <h1 className="text-lg font-semibold text-zinc-900">Cold Outreach</h1>
          <p className="mt-1 text-sm text-zinc-500">Sign in to continue.</p>
        </div>
        <label className="block text-sm font-medium text-zinc-700">
          Username
          <input value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" required className="mt-1 w-full rounded-md border border-zinc-300 px-3 py-2" />
        </label>
        <label className="block text-sm font-medium text-zinc-700">
          Password
          <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required className="mt-1 w-full rounded-md border border-zinc-300 px-3 py-2" />
        </label>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <button type="submit" disabled={submitting} className="w-full rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-60">
          {submitting ? "Signing in..." : "Sign in"}
        </button>
      </form>
    </main>
  );
}