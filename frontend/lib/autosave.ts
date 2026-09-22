import { useCallback, useEffect, useRef, useState } from "react";

export type SaveStatus = "saved" | "saving" | "error";

const RETRY_MS = 5000;

/**
 * Saves the latest value to the server shortly after the last change. Saves
 * run one at a time and in order, so an older save never overwrites a newer
 * one. A failed save is retried, and anything pending is saved when the page
 * or this view is left.
 */
export function useAutosave<T>(save: (value: T) => Promise<unknown>, delayMs = 800) {
  const [status, setStatus] = useState<SaveStatus>("saved");
  const saveRef = useRef(save);
  const pending = useRef<{ value: T } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const retry = useRef<() => void>(() => undefined);

  useEffect(() => {
    saveRef.current = save;
  }, [save]);

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const next = pending.current;
    if (!next) return;
    pending.current = null;
    queue.current = queue.current
      .then(() => saveRef.current(next.value))
      .then(() => {
        if (!pending.current) setStatus("saved");
      })
      .catch(() => {
        // Retry unless a newer value is already waiting to be saved.
        pending.current ??= next;
        setStatus("error");
        clearTimeout(timer.current);
        timer.current = setTimeout(() => retry.current(), RETRY_MS);
      });
  }, []);

  useEffect(() => {
    retry.current = flush;
  }, [flush]);

  const schedule = useCallback(
    (value: T) => {
      pending.current = { value };
      setStatus("saving");
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, delayMs);
    },
    [flush, delayMs],
  );

  useEffect(() => {
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [flush]);

  return { status, schedule };
}
