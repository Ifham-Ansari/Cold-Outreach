import { Logger, type LogLevel } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

const LEVELS: LogLevel[] = ['fatal', 'error', 'warn', 'log', 'debug', 'verbose'];

/** The levels to print, from LOG_LEVEL (default `log`). `debug` adds every poll request and skipped row. */
export function logLevels(): LogLevel[] {
  const wanted = (process.env.LOG_LEVEL ?? 'log').trim().toLowerCase() as LogLevel;
  const index = LEVELS.indexOf(wanted);
  return LEVELS.slice(0, index === -1 ? LEVELS.indexOf('log') + 1 : index + 1);
}

/** Requests slower than this are logged even when they are routine polls. */
const SLOW_REQUEST_MS = 1000;
const http = new Logger('HTTP');

/**
 * Logs each request with its status and duration. The dashboard polls several
 * GET routes every few seconds, so fast successful GETs are only shown at debug level.
 */
export function requestLogger(req: Request, res: Response, next: NextFunction) {
  const startedAt = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - startedAt;
    const line = `${req.method} ${req.originalUrl} ${res.statusCode} ${ms}ms`;
    if (res.statusCode >= 500) http.error(line);
    else if (res.statusCode >= 400) http.warn(line);
    else if (req.method !== 'GET' && req.method !== 'OPTIONS') http.log(line);
    else if (ms >= SLOW_REQUEST_MS) http.warn(`${line} (slow)`);
    else http.debug(line);
  });
  next();
}

export function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}
