"use client";

import { useState, type KeyboardEvent } from "react";
import { formatNumber } from "@/lib/format";
import { cx } from "./ui";

/**
 * Series colors, checked for color-blind separation and contrast on the white
 * card surface. Assigned in this fixed order, never by rank.
 */
export const SERIES_COLORS = ["#2a78d6", "#eb6834"] as const;

export interface ColumnSeries<K extends string> {
  key: K;
  label: string;
  color: string;
}

const PLOT_HEIGHT = 200;

/** A round axis maximum above `max`, and its ticks: 0, half and the top. */
function axis(max: number) {
  const rough = Math.max(max, 1) / 2;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((m) => m * power).find((candidate) => candidate >= rough) ?? rough;
  const top = Math.max(2, Math.ceil(step) * 2);
  return { top, ticks: [0, top / 2, top] };
}

/** "Sep 21" for a YYYY-MM-DD day in this browser's time zone. */
export function formatDay(date: string) {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/**
 * Stacked columns, one per day, oldest on the left. Hovering or focusing a
 * column shows every series' value for that day; arrow keys move between days.
 */
export function StackedColumns<K extends string>({
  data,
  series,
  label,
}: {
  data: ({ date: string } & Record<K, number>)[];
  series: ColumnSeries<K>[];
  /** Read out to screen readers for the plot. */
  label: string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const totals = data.map((day) => series.reduce((sum, s) => sum + day[s.key], 0));
  const { top, ticks } = axis(Math.max(0, ...totals));
  // A handful of dates along the bottom, always the first and last; on narrow screens only those and the middle one.
  const every = Math.max(1, Math.ceil(data.length / 5));
  const last = data.length - 1;
  const labelled = (i: number) => i === last || (i % every === 0 && last - i >= every / 2);
  const labelledNarrow = (i: number) => i === 0 || i === last || i === Math.floor(last / 2);

  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const step = event.key === "ArrowLeft" ? -1 : 1;
    setActive((current) => Math.min(data.length - 1, Math.max(0, (current ?? data.length - 1) + step)));
  }

  const day = active !== null ? data[active] : null;
  return (
    <div className="grid grid-cols-[2.5rem_1fr] gap-x-2">
      <div className="relative text-right text-xs tabular-nums text-zinc-500" style={{ height: PLOT_HEIGHT }} aria-hidden>
        {ticks.map((tick) => (
          <span key={tick} className="absolute right-0 -translate-y-1/2" style={{ top: `${100 - (tick / top) * 100}%` }}>
            {formatNumber(tick)}
          </span>
        ))}
      </div>
      <div
        className="relative outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40"
        style={{ height: PLOT_HEIGHT }}
        tabIndex={0}
        role="group"
        aria-label={`${label}. Use the left and right arrow keys to read each day.`}
        onKeyDown={onKeyDown}
        onFocus={() => setActive((current) => current ?? data.length - 1)}
        onBlur={() => setActive(null)}
        onPointerLeave={() => setActive(null)}
      >
        {ticks.map((tick) => (
          <div
            key={tick}
            className={cx("pointer-events-none absolute inset-x-0 h-px", tick === 0 ? "bg-zinc-300" : "bg-zinc-100")}
            style={{ top: `${100 - (tick / top) * 100}%` }}
          />
        ))}
        <div className="absolute inset-0 flex items-end gap-0.5">
          {data.map((entry, i) => (
            <div key={entry.date} className="flex h-full min-w-0 flex-1 items-end justify-center" onPointerEnter={() => setActive(i)}>
              <div
                className={cx("flex w-full max-w-6 flex-col-reverse gap-0.5 transition-opacity", active !== null && active !== i && "opacity-45")}
                style={{ height: `${(totals[i] / top) * 100}%` }}
              >
                {series
                  .filter((s) => entry[s.key] > 0)
                  .map((s, index, shown) => (
                    <div
                      key={s.key}
                      className={cx("min-h-px transition-opacity duration-200", index === shown.length - 1 && "rounded-t-[3px]")}
                      style={{ flexGrow: entry[s.key], backgroundColor: s.color }}
                    />
                  ))}
              </div>
            </div>
          ))}
        </div>
        {day && active !== null && (
          <div
            role="status"
            className="pointer-events-none absolute top-0 z-10 min-w-36 -translate-x-1/2 animate-fade-in rounded-xl border border-zinc-200/80 bg-white/95 px-3 py-2.5 text-xs shadow-pop backdrop-blur"
            style={{ left: `${Math.min(88, Math.max(12, ((active + 0.5) / data.length) * 100))}%` }}
          >
            <p className="mb-1 font-medium text-zinc-500">{formatDay(day.date)}</p>
            {series.map((s) => (
              <p key={s.key} className="flex items-center gap-2">
                <span className="h-0.5 w-3 shrink-0 rounded-full" style={{ backgroundColor: s.color }} />
                <b className="tabular-nums text-zinc-950">{formatNumber(day[s.key])}</b>
                <span className="text-zinc-600">{s.label}</span>
              </p>
            ))}
            <p className="mt-1 border-t border-zinc-100 pt-1 text-zinc-600">
              <b className="tabular-nums text-zinc-950">{formatNumber(totals[active])}</b> in total
            </p>
          </div>
        )}
      </div>
      <div />
      <div className="relative mt-1.5 h-4 text-xs text-zinc-500" aria-hidden>
        {data.map((entry, i) =>
          labelled(i) || labelledNarrow(i) ? (
            <span
              key={entry.date}
              className={cx("absolute whitespace-nowrap", !labelledNarrow(i) && "hidden sm:inline", !labelled(i) && "sm:hidden")}
              style={
                i === data.length - 1
                  ? { right: 0 }
                  : { left: `${((i + 0.5) / data.length) * 100}%`, transform: i === 0 ? undefined : "translateX(-50%)" }
              }
            >
              {formatDay(entry.date)}
            </span>
          ) : null,
        )}
      </div>
    </div>
  );
}

/** The key for a chart with two or more series: a bar swatch per series. */
export function Legend<K extends string>({ series }: { series: ColumnSeries<K>[] }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-zinc-600">
      {series.map((s) => (
        <li key={s.key} className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-[2px]" style={{ backgroundColor: s.color }} />
          {s.label}
        </li>
      ))}
    </ul>
  );
}

/**
 * Horizontal bars for one series, each directly labeled with its value and,
 * when given, its share of `base`.
 */
export function HorizontalBars({
  rows,
  color,
  base,
  baseLabel,
}: {
  /** `note` replaces the share of `base` next to the value, e.g. "63% of the step before". */
  rows: { label: string; value: number; note?: string }[];
  color: string;
  /** Shares are shown as a percentage of this. */
  base?: number;
  baseLabel?: string;
}) {
  const [active, setActive] = useState<string | null>(null);
  const max = Math.max(1, ...rows.map((row) => row.value));
  return (
    <ul className="space-y-1" onPointerLeave={() => setActive(null)}>
      {rows.map((row) => {
        const share = base ? Math.round((row.value / base) * 100) : null;
        const detail = `${formatNumber(row.value)}${row.note ? `, ${row.note}` : share !== null ? `, ${share}% of ${baseLabel}` : ""}`;
        return (
          <li
            key={row.label}
            className={cx("grid grid-cols-[6.5rem_1fr] items-center gap-3 rounded-lg px-1.5 py-1.5 text-sm transition-colors duration-150", active === row.label && "bg-indigo-50/50")}
            onPointerEnter={() => setActive(row.label)}
            title={`${row.label}: ${detail}`}
          >
            <span className="truncate text-zinc-700">{row.label}</span>
            <span className="flex min-w-0 items-center gap-2" aria-label={detail}>
              <span
                className={cx("h-5 shrink-0 rounded-r-md transition-[opacity,width] duration-200 ease-out-soft", active !== null && active !== row.label && "opacity-45")}
                style={{ width: `calc((100% - 6.5rem) * ${row.value / max})`, backgroundColor: color }}
              />
              <span className="whitespace-nowrap text-xs text-zinc-500" aria-hidden>
                <b className="font-semibold tabular-nums text-zinc-900">{formatNumber(row.value)}</b>
                {row.note ? <span className="ml-1 tabular-nums">{row.note}</span> : share !== null && <span className="ml-1 tabular-nums">{share}%</span>}
              </span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
