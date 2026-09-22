"use client";

import { createContext, forwardRef, use, useEffect, useRef, useState, type ButtonHTMLAttributes, type ComponentProps, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Info, XCircle } from "lucide-react";

export function cx(...classes: (string | false | null | undefined)[]) {
  return classes.filter(Boolean).join(" ");
}

/** The one card surface: every panel, metric and table container is built on it. */
export const surface = "rounded-xl border border-zinc-200/80 bg-white shadow-card";

/** Adds the lift-on-hover interaction to a `surface`. Pair with `group` for inner effects. */
export const surfaceHover =
  "transition-[transform,box-shadow,border-color] duration-200 ease-out-soft hover:-translate-y-0.5 hover:border-indigo-200/90 hover:shadow-card-hover";

/** Native selects, styled to match `Input`. Callers add their own width. */
export const selectClass =
  "select-field rounded-lg border border-zinc-200 bg-white py-2 pl-3 pr-8 text-sm text-zinc-800 shadow-xs transition-[border-color,box-shadow] duration-150 hover:border-zinc-300 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/15 disabled:cursor-not-allowed disabled:bg-zinc-50 disabled:text-zinc-400";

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
  /** The toast that is about to be removed, so it can animate out first. */
  const [leavingToastId, setLeavingToastId] = useState<number | null>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!confirmation) return;
    cancelButton.current?.focus();
  }, [confirmation]);

  // Escape closes the dialog the same way clicking the backdrop does.
  useEffect(() => {
    if (!confirmation) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      confirmation.resolve(false);
      setConfirmation(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmation]);

  useEffect(() => {
    if (!toastMessage) return;
    const { id } = toastMessage;
    const leaving = window.setTimeout(() => setLeavingToastId(id), 4750);
    const timer = window.setTimeout(() => setToastMessage(null), 5000);
    return () => {
      window.clearTimeout(leaving);
      window.clearTimeout(timer);
    };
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
        <div
          className="fixed inset-0 z-50 flex animate-fade-in items-center justify-center bg-zinc-950/40 p-4 backdrop-blur-[3px]"
          role="presentation"
          onMouseDown={() => closeConfirmation(false)}
        >
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="confirmation-title"
            aria-describedby="confirmation-description"
            className="w-full max-w-md animate-pop-in rounded-2xl border border-zinc-200/80 bg-white p-6 shadow-pop"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <h2 id="confirmation-title" className="text-lg font-semibold tracking-tight text-zinc-950">{confirmation.title}</h2>
            <div id="confirmation-description" className="mt-2 text-sm leading-6 text-zinc-600">{confirmation.description}</div>
            <div className="mt-6 flex justify-end gap-2">
              <Button ref={cancelButton} onClick={() => closeConfirmation(false)}>Cancel</Button>
              <Button variant={confirmation.tone === "danger" ? "danger" : "primary"} onClick={() => closeConfirmation(true)}>
                {confirmation.confirmLabel ?? "Confirm"}
              </Button>
            </div>
          </section>
        </div>
      )}
      {toastMessage && (
        <div className="pointer-events-none fixed inset-x-4 bottom-4 z-50 flex justify-center sm:inset-x-auto sm:right-6 sm:bottom-6 sm:justify-end" aria-live="polite">
          <div
            key={toastMessage.id}
            className={cx(
              "pointer-events-auto flex w-full max-w-sm items-start gap-2.5 rounded-xl border bg-white px-4 py-3 text-sm shadow-pop",
              leavingToastId === toastMessage.id ? "animate-toast-out" : "animate-toast-in",
              toastTones[toastMessage.tone],
            )}
          >
            <span className={cx("mt-px shrink-0", toastIconTones[toastMessage.tone])}>{toneIcon(toastMessage.tone)}</span>
            <div className="min-w-0 flex-1 leading-6 text-zinc-700">{toastMessage.message}</div>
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
    <section className={cx(surface, "overflow-hidden")}>
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-100 bg-zinc-50/40 px-5 py-4">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-lg bg-linear-to-b from-indigo-500 to-indigo-600 text-xs font-semibold text-white shadow-brand">
            {number}
          </span>
          <div>
            <h2 className="text-base font-semibold tracking-tight text-zinc-900">{title}</h2>
            {description && <p className="mt-0.5 text-sm leading-6 text-zinc-500">{description}</p>}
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
  primary:
    "bg-linear-to-b from-indigo-500 to-indigo-600 text-white shadow-brand hover:from-indigo-400 hover:to-indigo-500 hover:shadow-card-hover disabled:bg-none disabled:bg-indigo-300 disabled:shadow-none",
  secondary:
    "border border-zinc-200 bg-white text-zinc-700 shadow-xs hover:border-zinc-300 hover:bg-zinc-50 hover:shadow-sm disabled:border-zinc-200 disabled:bg-zinc-50 disabled:text-zinc-400 disabled:shadow-none",
  ghost: "text-zinc-600 hover:bg-zinc-100/80 hover:text-zinc-900 disabled:text-zinc-300",
  danger:
    "border border-red-200 bg-white text-red-600 shadow-xs hover:border-red-300 hover:bg-red-50 disabled:border-zinc-200 disabled:text-red-300 disabled:shadow-none",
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
        "inline-flex items-center justify-center gap-2 rounded-lg font-medium",
        "transition-[background-color,border-color,box-shadow,color,transform] duration-150 ease-out-soft",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40 focus-visible:ring-offset-2 focus-visible:ring-offset-white",
        "active:translate-y-px disabled:cursor-not-allowed disabled:active:translate-y-0",
        size === "sm" ? "px-2.5 py-1.5 text-xs" : "px-3.5 py-2 text-sm",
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
      <span className="mb-1.5 block text-sm font-medium text-zinc-700">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block text-xs leading-5 text-zinc-500">{hint}</span>}
    </label>
  );
}

// No width here: callers pass w-full or a fixed width, so the two never conflict.
const inputClass =
  "rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-900 shadow-xs transition-[border-color,box-shadow] duration-150 placeholder:text-zinc-400 hover:border-zinc-300 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/15 disabled:cursor-not-allowed disabled:bg-zinc-50 disabled:text-zinc-400";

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
    <div className="inline-flex flex-wrap rounded-lg border border-zinc-200 bg-zinc-100/70 p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          onClick={() => onChange(option.value)}
          className={cx(
            "rounded-[0.3rem] px-3 py-1.5 text-sm font-medium transition-[background-color,color,box-shadow] duration-150 ease-out-soft",
            value === option.value ? "bg-white text-indigo-700 shadow-xs" : "text-zinc-600 hover:text-zinc-900",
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
  neutral: "bg-zinc-100 text-zinc-600 ring-zinc-500/10",
  success: "bg-emerald-50 text-emerald-700 ring-emerald-600/15",
  danger: "bg-red-50 text-red-700 ring-red-600/15",
  warning: "bg-amber-50 text-amber-700 ring-amber-600/20",
  info: "bg-indigo-50 text-indigo-700 ring-indigo-600/15",
};

export function Badge({ tone = "neutral", children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span
      title={title}
      className={cx("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ring-inset", badgeTones[tone])}
    >
      {children}
    </span>
  );
}

const alertTones: Record<Exclude<Tone, "neutral">, string> = {
  success: "border-emerald-200/80 bg-emerald-50/70 text-emerald-900",
  danger: "border-red-200/80 bg-red-50/70 text-red-900",
  warning: "border-amber-200/80 bg-amber-50/70 text-amber-900",
  info: "border-indigo-200/80 bg-indigo-50/60 text-indigo-950",
};

const alertIconTones: Record<Exclude<Tone, "neutral">, string> = {
  success: "text-emerald-600",
  danger: "text-red-600",
  warning: "text-amber-600",
  info: "text-indigo-600",
};

const toastTones: Record<ToastTone, string> = {
  success: "border-emerald-200/80",
  danger: "border-red-200/80",
  info: "border-zinc-200/80",
};

const toastIconTones: Record<ToastTone, string> = {
  success: "text-emerald-600",
  danger: "text-red-600",
  info: "text-indigo-600",
};

function toneIcon(tone: Exclude<Tone, "neutral">) {
  if (tone === "success") return <CheckCircle2 className="size-4" aria-hidden />;
  if (tone === "danger") return <XCircle className="size-4" aria-hidden />;
  if (tone === "warning") return <AlertTriangle className="size-4" aria-hidden />;
  return <Info className="size-4" aria-hidden />;
}

export function Alert({ tone = "info", children }: { tone?: Exclude<Tone, "neutral">; children: ReactNode }) {
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={cx("flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-sm leading-6", alertTones[tone])}
    >
      <span className={cx("mt-1 shrink-0", alertIconTones[tone])}>{toneIcon(tone)}</span>
      <div className="min-w-0 flex-1 whitespace-pre-line">{children}</div>
    </div>
  );
}

/** A page's eyebrow, title, description and primary action. */
export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow: string;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <section className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
      <div className="min-w-0 max-w-3xl">
        <p className="flex items-center gap-2 text-[0.69rem] font-semibold tracking-[0.16em] text-indigo-600 uppercase">
          <span aria-hidden className="h-px w-5 rounded-full bg-linear-to-r from-indigo-500 to-violet-400" />
          {eyebrow}
        </p>
        <h2 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-950">{title}</h2>
        {description && <p className="mt-1.5 text-sm leading-6 text-zinc-500">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </section>
  );
}

/** A titled panel. `bodyClassName` replaces the default padding when a table needs the full width. */
export function Card({
  title,
  subtitle,
  actions,
  children,
  className,
  bodyClassName,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={cx(surface, "overflow-hidden", className)}>
      {(title || actions) && (
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-100 px-5 py-4">
          <div className="min-w-0">
            {title && <h3 className="text-sm font-semibold tracking-tight text-zinc-900">{title}</h3>}
            {subtitle && <p className="mt-0.5 text-xs leading-5 text-zinc-500">{subtitle}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </header>
      )}
      <div className={bodyClassName ?? "px-5 py-4"}>{children}</div>
    </section>
  );
}

export type StatTone = "neutral" | "indigo" | "violet" | "emerald" | "amber" | "rose";

const statTones: Record<StatTone, string> = {
  neutral: "bg-zinc-100 text-zinc-600 ring-zinc-500/10",
  indigo: "bg-indigo-50 text-indigo-600 ring-indigo-600/15",
  violet: "bg-violet-50 text-violet-600 ring-violet-600/15",
  emerald: "bg-emerald-50 text-emerald-600 ring-emerald-600/15",
  amber: "bg-amber-50 text-amber-600 ring-amber-600/20",
  rose: "bg-rose-50 text-rose-600 ring-rose-600/15",
};

/** One number with its label and a line of context: the shape every page's metrics share. */
export function StatCard({
  icon,
  tone = "indigo",
  label,
  value,
  detail,
  highlight = false,
  className,
}: {
  icon?: ReactNode;
  tone?: StatTone;
  label: ReactNode;
  value: ReactNode;
  detail?: ReactNode;
  /** Draws the card in the accent color, for the number that needs attention. */
  highlight?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cx(
        "group rounded-xl border bg-white p-4 shadow-card",
        "transition-[transform,box-shadow,border-color] duration-200 ease-out-soft hover:-translate-y-0.5 hover:shadow-card-hover",
        highlight ? "border-indigo-300 ring-1 ring-indigo-100 hover:border-indigo-400" : "border-zinc-200/80 hover:border-indigo-200/90",
        className,
      )}
    >
      <div className="flex items-center gap-2.5">
        {icon && (
          <span
            className={cx(
              "flex size-8 shrink-0 items-center justify-center rounded-lg ring-1 ring-inset transition-transform duration-200 ease-out-soft group-hover:scale-105 [&_svg]:size-4",
              statTones[tone],
            )}
          >
            {icon}
          </span>
        )}
        <p className="min-w-0 truncate text-sm font-medium text-zinc-600">{label}</p>
      </div>
      <p className={cx("mt-3 text-[1.7rem] leading-none font-semibold tracking-tight tabular-nums", highlight ? "text-indigo-700" : "text-zinc-950")}>
        {value}
      </p>
      {detail && <p className="mt-2 text-xs leading-5 text-zinc-500">{detail}</p>}
    </div>
  );
}

/** Shown where content would be: an icon, what is missing, and the action that fills it. */
export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cx("flex flex-col items-center px-6 py-12 text-center", className)}>
      {icon && (
        <span className="flex size-11 items-center justify-center rounded-xl border border-zinc-200/80 bg-zinc-50 text-zinc-400 [&_svg]:size-5" aria-hidden>
          {icon}
        </span>
      )}
      <p className="mt-3 text-sm font-semibold text-zinc-900">{title}</p>
      {description && <p className="mt-1 max-w-md text-sm leading-6 text-zinc-500">{description}</p>}
      {action && <div className="mt-4 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}

/** A shimmering placeholder block. Size it with `className`. */
export function Skeleton({ className }: { className?: string }) {
  return <span aria-hidden className={cx("skeleton block", className)} />;
}

/** Placeholder metric cards, the same size as the real ones. */
export function SkeletonStats({ count = 4, className }: { count?: number; className?: string }) {
  return (
    <>
      {Array.from({ length: count }, (_, card) => (
        <div key={card} className={cx(surface, "p-4", className)}>
          <div className="flex items-center gap-2.5">
            <Skeleton className="size-8 rounded-lg" />
            <Skeleton className="h-3 w-24" />
          </div>
          <Skeleton className="mt-3.5 h-6 w-20" />
          <Skeleton className="mt-3 h-2.5 w-28" />
        </div>
      ))}
    </>
  );
}

/** Placeholder rows for a table body while the first page loads. */
export function SkeletonRows({ rows = 6, columns }: { rows?: number; columns: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, row) => (
        <tr key={row}>
          {Array.from({ length: columns }, (_, column) => (
            <td key={column} className="px-3 py-3">
              <Skeleton className={cx("h-3", column === 0 ? "w-36" : "w-16")} />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

/** Placeholder lines for a list or panel body. */
export function SkeletonLines({ rows = 4, className }: { rows?: number; className?: string }) {
  return (
    <div className={cx("space-y-3.5", className)}>
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className="flex items-center gap-3">
          <Skeleton className="h-3 w-full max-w-64" />
          <Skeleton className="ml-auto h-3 w-16" />
        </div>
      ))}
    </div>
  );
}

/** Whether the emails being written are saved to the server. */
export function SaveStatusText({ status }: { status: "saved" | "saving" | "error" }) {
  return (
    <span
      role="status"
      className={cx("inline-flex items-center gap-1.5 text-xs", status === "error" ? "font-medium text-red-600" : "text-zinc-500")}
    >
      {status === "saving" && <Spinner className="size-3 text-zinc-400" />}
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
    <div className={cx("h-2 overflow-hidden rounded-full bg-zinc-100 ring-1 ring-zinc-900/5 ring-inset", className)}>
      <div
        className="h-full rounded-full bg-linear-to-r from-indigo-500 to-violet-500 transition-[width] duration-500 ease-out-soft"
        style={{ width: `${Math.min(100, Math.max(0, value * 100))}%` }}
      />
    </div>
  );
}
