"use client";

import { useEffect, useState } from "react";
import { api, errorText, type Account, type AccountInput, type Provider } from "@/lib/api";
import { Alert, Badge, Button, Card, cx, Field, Input, PageHeader, Segmented, SenderName, useNotifications } from "./ui";

const PROVIDER_LABELS: Record<Provider, string> = {
  gmail: "Gmail",
  zoho: "Company email (Zoho)",
  custom: "Other SMTP",
};

const PROVIDER_HELP: Record<Provider, { emailPlaceholder: string; passwordLabel: string; help: string }> = {
  gmail: {
    emailPlaceholder: "you@gmail.com",
    passwordLabel: "App Password",
    help: "Use a 16-character App Password, not your normal Gmail password. Turn on 2-Step Verification, then create one at myaccount.google.com/apppasswords.",
  },
  zoho: {
    emailPlaceholder: "ifham@brandwings.online",
    passwordLabel: "Password",
    help: "brandwings.online mail is hosted by Zoho. Use your Zoho Mail password. If two-factor login is on, create an app-specific password in Zoho Accounts → Security → App Passwords.",
  },
  custom: {
    emailPlaceholder: "you@company.com",
    passwordLabel: "Password",
    help: "Get the SMTP host and port from your email provider. Port 465 uses SSL; port 587 uses STARTTLS.",
  },
};

export function SenderPanel({
  selected,
  onSelect,
  onOpen,
}: {
  selected: Account | null;
  onSelect: (account: Account | null) => void;
  /** Opens the sender's outreach page. */
  onOpen?: (account: Account) => void;
}) {
  const { confirm, toast } = useNotifications();
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [checking, setChecking] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "danger"; text: string } | null>(null);

  useEffect(() => {
    api.accounts
      .list()
      .then((list) => {
        setAccounts(list);
        if (list.length === 0) setAdding(true);
        else onSelect(list[0]);
      })
      .catch((err) => setLoadError(errorText(err)));
    // Load once on mount; onSelect is a stable state setter in the parent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function verify(account: Account) {
    setChecking(account.id);
    setNotice(null);
    try {
      await api.accounts.verify(account.id);
      setNotice({ tone: "success", text: `Login to ${account.email} works.` });
    } catch (err) {
      setNotice({ tone: "danger", text: errorText(err) });
    } finally {
      setChecking(null);
    }
  }

  async function remove(account: Account) {
    if (!(await confirm({ title: "Remove sender?", description: `Remove ${account.email} from this app? Nothing changes in the mailbox itself.`, confirmLabel: "Remove", tone: "danger" }))) return;
    try {
      await api.accounts.remove(account.id);
      const rest = (accounts ?? []).filter((a) => a.id !== account.id);
      setAccounts(rest);
      if (selected?.id === account.id) onSelect(rest[0] ?? null);
      toast(`${account.email} was removed.`, "success");
    } catch (err) {
      setNotice({ tone: "danger", text: errorText(err) });
    }
  }

  function saved(account: Account) {
    setAccounts((current) => [...(current ?? []).filter((a) => a.id !== account.id), account]);
    onSelect(account);
    setAdding(false);
    setNotice({ tone: "success", text: `Connected ${account.email} (${account.host}).` });
  }

  return (
    <div className="animate-fade-up space-y-6">
      <PageHeader
        eyebrow="Workspace"
        title="Sender accounts"
        description="The mailboxes your emails are sent from. Every lead file is assigned to one of them."
        actions={
          !adding && (
            <Button variant="primary" onClick={() => setAdding(true)}>
              + Add sender
            </Button>
          )
        }
      />
      <Card title="Connected senders" subtitle="Choose the sender to work with, test its login, or remove it.">
        <div className="space-y-3">
          {loadError && <Alert tone="danger">{loadError}</Alert>}
          {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

          {accounts && accounts.length > 0 && (
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {accounts.map((account) => {
                const active = selected?.id === account.id;
                return (
                  <li key={account.id} className="min-w-0">
                    <div
                      className={cx(
                        "flex items-center gap-3 rounded-xl border bg-white px-3.5 py-3 shadow-xs",
                        "transition-[background-color,border-color,box-shadow] duration-200 ease-out-soft",
                        active ? "border-indigo-300 bg-indigo-50/60 ring-1 ring-indigo-500/20" : "border-zinc-200 hover:border-zinc-300 hover:shadow-sm",
                      )}
                    >
                      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                        <input
                          type="radio"
                          name="sender"
                          checked={active}
                          onChange={() => onSelect(account)}
                          className="size-4 accent-indigo-600"
                        />
                        <span className="min-w-0">
                          <SenderName account={account} className="text-sm" />
                          <span className="mt-0.5 flex items-center gap-1.5 text-xs text-zinc-500">
                            <Badge>{PROVIDER_LABELS[account.provider]}</Badge>
                            {account.host}
                          </span>
                        </span>
                      </label>
                      {onOpen && (
                        <Button size="sm" variant="secondary" onClick={() => onOpen(account)}>
                          Open
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" busy={checking === account.id} onClick={() => verify(account)}>
                        Test
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => remove(account)} aria-label={`Remove ${account.email}`}>
                        Remove
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {adding && (
            <AddSenderForm
              onSaved={saved}
              onCancel={accounts && accounts.length > 0 ? () => setAdding(false) : undefined}
            />
          )}
        </div>
      </Card>
    </div>
  );
}

function AddSenderForm({ onSaved, onCancel }: { onSaved: (account: Account) => void; onCancel?: () => void }) {
  const [form, setForm] = useState<AccountInput>({
    provider: "zoho",
    email: "",
    password: "",
    fromName: "",
    host: "",
    port: 465,
    secure: true,
  });
  const [showPassword, setShowPassword] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const help = PROVIDER_HELP[form.provider];

  const update = (patch: Partial<AccountInput>) => setForm((f) => ({ ...f, ...patch }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    // The browser already requires each field and checks the email format;
    // these catch values that are only spaces.
    const fromName = form.fromName.trim();
    if (!fromName) return setError("Name is required.");
    if (!form.password.trim()) return setError("Password is required.");
    setSaving(true);
    setError(null);
    try {
      const input: AccountInput =
        form.provider === "custom"
          ? { ...form, fromName }
          : { provider: form.provider, email: form.email, password: form.password, fromName };
      onSaved(await api.accounts.save(input));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} className="animate-fade-up space-y-4 rounded-xl border border-zinc-200 bg-zinc-50/60 p-5">
      <Segmented
        value={form.provider}
        onChange={(provider) => update({ provider })}
        options={(Object.keys(PROVIDER_LABELS) as Provider[]).map((value) => ({ value, label: PROVIDER_LABELS[value] }))}
      />
      <p className="text-xs leading-5 text-zinc-500">{help.help}</p>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" hint="Shown with this account and to recipients, e.g. “Ifham from Brandwings”.">
          <Input
            required
            maxLength={100}
            autoComplete="off"
            value={form.fromName}
            onChange={(e) => update({ fromName: e.target.value })}
            placeholder="Ifham from Brandwings"
          />
        </Field>
        <Field label="Email address">
          <Input
            type="email"
            required
            autoComplete="off"
            placeholder={help.emailPlaceholder}
            value={form.email}
            onChange={(e) => update({ email: e.target.value })}
          />
        </Field>
        <Field label={help.passwordLabel}>
          <div className="relative">
            <Input
              type={showPassword ? "text" : "password"}
              required
              autoComplete="new-password"
              value={form.password}
              onChange={(e) => update({ password: e.target.value })}
              className="pr-16"
            />
            <button
              type="button"
              onClick={() => setShowPassword((s) => !s)}
              className="absolute inset-y-0 right-2 my-auto h-6 rounded-md px-2 text-xs font-medium text-zinc-500 transition-colors duration-150 hover:bg-zinc-100 hover:text-zinc-700"
            >
              {showPassword ? "Hide" : "Show"}
            </button>
          </div>
        </Field>
        {form.provider === "custom" && (
          <div className="grid grid-cols-[1fr_6rem] gap-3">
            <Field label="SMTP host">
              <Input required value={form.host} onChange={(e) => update({ host: e.target.value })} placeholder="smtp.example.com" />
            </Field>
            <Field label="Port">
              <Input
                type="number"
                required
                value={form.port}
                onChange={(e) => {
                  const port = Number(e.target.value);
                  update({ port, secure: port === 465 });
                }}
              />
            </Field>
          </div>
        )}
      </div>

      {error && <Alert tone="danger">{error}</Alert>}

      <div className="flex items-center gap-2">
        <Button type="submit" variant="primary" busy={saving}>
          {saving ? "Checking login…" : "Connect & save"}
        </Button>
        {onCancel && (
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <span className="text-xs text-zinc-500">We log in to the mail server first; the password is stored encrypted.</span>
      </div>
    </form>
  );
}
