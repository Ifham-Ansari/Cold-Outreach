"use client";

import { createContext, forwardRef, use, useEffect, useRef, useState, type ButtonHTMLAttributes, type ComponentProps, type ReactNode } from "react";

export function cx(...classes: (string | false | null | undefined)[]) {
  return classes.filter(Boolean).join(" ");
}

type ToastTone = "success" | "danger" | "info";

type Confirmation = {
  title: string;
  description: ReactNode;
  confirmLabel?: string;
  tone?: "danger" | "primary";
};

type NotificationContextValue = {
  confirm: (confirmation: Confirmation) => Promise<boolean>;
  toast: (message: ReactNode, tone?: ToastTone) => void;
};

const NotificationContext = createContext<NotificationContextValue | null>(null);

export function NotificationsProvider({ children }: { children: ReactNode }) {
  const [confirmation, setConfirmation] = useState<(Confirmation & { resolve: (confirmed: boolean) => void }) | null>(null);
  const [toastMessage, setToastMessage] = useState<{ id: number; message: ReactNode; tone: ToastTone } | null>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!confirmation) return;
    cancelButton.current?.focus();
  }, [confirmation]);

  useEffect(() => {
    if (!toastMessage) return;
    const timer = window.setTimeout(() => setToastMessage(null), 5000);
    return () => window.clearTimeout(timer);
  }, [toastMessage]);

  function confirm(next: Confirmation) {
    return new Promise<boolean>((resolve) => setConfirmation({ ...next, resolve }));
  }

  function closeConfirmation(confirmed: boolean) {
    confirmation?.resolve(confirmed);
    setConfirmation(null);
  }

  function toast(message: ReactNode, tone: ToastTone = "info") {
    setToastMessage({ id: Date.now(), message, tone });
  }

  return (
    <NotificationContext value={{ confirm, toast }}>
      {children}
      {confirmation && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/30 p-4" role="presentation" onMouseDown={() => closeConfirmation(false)}>
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="confirmation-title"
            aria-describedby="confirmation-description"
            className="w-full max-w-md rounded-lg bg-white p-5 shadow-xl"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <h2 id="confirmation-title" className="text-base font-semibold text-zinc-900">{confirmation.title}</h2>
            <div id="confirmation-description" className="mt-2 text-sm leading-6 text-zinc-600">{confirmation.description}</div>
            <div className="mt-5 flex justify-end gap-2">
              <Button ref={cancelButton} onClick={() => closeConfirmation(false)}>Cancel</Button>
              <Button variant={confirmation.tone === "danger" ? "danger" : "primary"} onClick={() => closeConfirmation(true)}>
                {confirmation.confirmLabel ?? "Confirm"}
              </Button>
            </div>
          </section>
        </div>
      )}
      {toastMessage && (
        <div className="pointer-events-none fixed inset-x-4 bottom-4 z-50 flex justify-center sm:justify-end" aria-live="polite">
          <div key={toastMessage.id} className={cx("pointer-events-auto w-full max-w-sm rounded-lg border px-4 py-3 text-sm shadow-lg", alertTones[toastMessage.tone])}>
            {toastMessage.message}
          </div>
        </div>
      )}
    </NotificationContext>
  );
}

export function useNotifications() {
  const notifications = use(NotificationContext);
  if (!notifications) throw new Error("useNotifications must be used within NotificationsProvider.");
  return notifications;
}

export function Step({
  number,
  title,
  description,
  actions,
  children,
}: {
  number: number;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-xl border border-zinc-200 bg-white shadow-sm">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-100 px-5 py-4">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-xs font-semibold text-white">
            {number}
          </span>
          <div>
            <h2 className="text-base font-semibold text-zinc-900">{title}</h2>
            {description && <p className="mt-0.5 text-sm text-zinc-500">{description}</p>}
          </div>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      <div className="px-5 py-4">{children}</div>
    </section>
  );
}

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

const buttonStyles: Record<ButtonVariant, string> = {
  primary: "bg-indigo-600 text-white hover:bg-indigo-500 disabled:bg-indigo-300",
  secondary: "border border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50 disabled:text-zinc-400",
  ghost: "text-zinc-600 hover:bg-zinc-100 disabled:text-zinc-300",
  danger: "border border-red-200 bg-white text-red-600 hover:bg-red-50 disabled:text-red-300",
};

export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: "sm" | "md"; busy?: boolean }>(function Button({
  variant = "secondary",
  size = "md",
  busy,
  className,
  children,
  disabled,
  ...props
}, ref) {
  return (
    <button
      ref={ref}
      type="button"
      disabled={disabled || busy}
      className={cx(
        "inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-colors disabled:cursor-not-allowed",
        size === "sm" ? "px-2.5 py-1 text-xs" : "px-3.5 py-2 text-sm",
        buttonStyles[variant],
        className,
      )}
      {...props}
    >
      {busy && <Spinner />}
      {children}
    </button>
  );
});

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cx("inline-block size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent", className)}
    />
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block [&_input]:w-full">
      <span className="mb-1 block text-sm font-medium text-zinc-700">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-zinc-500">{hint}</span>}
    </label>
  );
}

// No width here: callers pass w-full or a fixed width, so the two never conflict.
const inputClass =
  "rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 disabled:bg-zinc-50";

export function Input({ className, ...props }: ComponentProps<"input">) {
  return <input className={cx(inputClass, className)} {...props} />;
}

export function Textarea({ className, ...props }: ComponentProps<"textarea">) {
  return <textarea className={cx(inputClass, "w-full leading-relaxed", className)} {...props} />;
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="inline-flex flex-wrap rounded-lg border border-zinc-300 bg-zinc-50 p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          onClick={() => onChange(option.value)}
          className={cx(
            "rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
            value === option.value ? "bg-white text-indigo-700 shadow-sm" : "text-zinc-600 hover:text-zinc-900",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

type Tone = "neutral" | "success" | "danger" | "warning" | "info";

const badgeTones: Record<Tone, string> = {
  neutral: "bg-zinc-100 text-zinc-600",
  success: "bg-emerald-50 text-emerald-700",
  danger: "bg-red-50 text-red-700",
  warning: "bg-amber-50 text-amber-700",
  info: "bg-indigo-50 text-indigo-700",
};

export function Badge({ tone = "neutral", children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span title={title} className={cx("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium", badgeTones[tone])}>
      {children}
    </span>
  );
}

const alertTones: Record<Exclude<Tone, "neutral">, string> = {
  success: "border-emerald-200 bg-emerald-50 text-emerald-800",
  danger: "border-red-200 bg-red-50 text-red-800",
  warning: "border-amber-200 bg-amber-50 text-amber-800",
  info: "border-indigo-200 bg-indigo-50 text-indigo-800",
};

export function Alert({ tone = "info", children }: { tone?: Exclude<Tone, "neutral">; children: ReactNode }) {
  return (
    <div role={tone === "danger" ? "alert" : "status"} className={cx("whitespace-pre-line rounded-lg border px-3 py-2 text-sm", alertTones[tone])}>
      {children}
    </div>
  );
}

/** Whether the emails being written are saved to the server. */
export function SaveStatusText({ status }: { status: "saved" | "saving" | "error" }) {
  return (
    <span role="status" className={cx("text-xs", status === "error" ? "font-medium text-red-600" : "text-zinc-500")}>
      {status === "saved" ? "All changes saved" : status === "saving" ? "Saving…" : "Couldn’t save. Retrying…"}
    </span>
  );
}

/** A sender's name with its email under it. Senders saved without a name show just the email. */
export function SenderName({ account, className }: { account: { email: string; fromName?: string }; className?: string }) {
  return (
    <span className={cx("block min-w-0", className)}>
      <span className="block truncate font-medium text-zinc-900">{account.fromName || account.email}</span>
      {account.fromName && <span className="block truncate text-xs text-zinc-500">{account.email}</span>}
    </span>
  );
}

export function ProgressBar({ value, className }: { value: number; className?: string }) {
  return (
    <div className={cx("h-2 overflow-hidden rounded-full bg-zinc-100", className)}>
      <div
        className="h-full rounded-full bg-indigo-600 transition-[width] duration-500"
        style={{ width: `${Math.min(100, Math.max(0, value * 100))}%` }}
      />
    </div>
  );
}
