export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api";

export type Provider = "gmail" | "zoho" | "custom";

export interface Account {
  id: string;
  provider: Provider;
  email: string;
  fromName: string;
  host: string;
  port: number;
  secure: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AccountInput {
  provider: Provider;
  email: string;
  password: string;
  fromName?: string;
  host?: string;
  port?: number;
  secure?: boolean;
}

export type RowStatus = "pending" | "sent" | "failed";

export interface ContactRow {
  row: number;
  businessName: string;
  location: string;
  email: string;
  valid: boolean;
  status: RowStatus;
  lastAttemptAt: string | null;
  error: string | null;
}

export interface ListSummary {
  id: string;
  fileName: string;
  sheetName: string;
  uploadedAt: string;
  headers: { businessName: string | null; location: string | null; email: string };
  total: number;
  valid: number;
  sent: number;
  failed: number;
}

export interface ContactsPage {
  list: ListSummary;
  page: number;
  pageSize: number;
  totalPages: number;
  rows: ContactRow[];
}

export interface RangeStats {
  total: number;
  toSend: number;
  invalid: number;
  alreadySent: number;
  duplicates: number;
}

export type AttachmentKind = "document" | "video";

export interface Attachment {
  id: string;
  kind: AttachmentKind;
  originalName: string;
  mimeType: string;
  size: number;
  uploadedAt: string;
}

export type CampaignStatus = "running" | "completed" | "cancelled" | "stopped" | "interrupted";

export interface CampaignLogEntry {
  row: number;
  email: string;
  businessName: string;
  result: "sent" | "failed" | "skipped";
  message: string | null;
  at: string;
}

export interface Campaign {
  id: string;
  accountId: string;
  accountEmail: string;
  listId: string;
  listName: string;
  fromRow: number;
  toRow: number;
  subject: string;
  attachmentName: string | null;
  delaySeconds: number;
  status: CampaignStatus;
  total: number;
  toSend: number;
  sent: number;
  failed: number;
  skipped: number;
  currentRow: number | null;
  nextSendAt: string | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  log?: CampaignLogEntry[];
}

export interface EmailContent {
  accountId: string;
  subject: string;
  body: string;
  attachmentId: string | null;
}

export interface CampaignInput extends EmailContent {
  listId: string;
  fromRow: number;
  toRow: number;
  delaySeconds: number;
  skipAlreadySent: boolean;
}

export class ApiError extends Error {}

const TOKEN_KEY = "cold-outreach-token";

export function setAccessToken(token: string | null) {
  if (typeof window === "undefined") return;
  if (token) window.localStorage.setItem(TOKEN_KEY, token);
  else window.localStorage.removeItem(TOKEN_KEY);
}

export function hasAccessToken() {
  return typeof window !== "undefined" && Boolean(window.localStorage.getItem(TOKEN_KEY));
}

function messageFrom(data: unknown, status: number): string {
  const message = (data as { message?: unknown } | null)?.message;
  if (Array.isArray(message)) return message.join("\n");
  if (typeof message === "string") return message;
  return `Request failed (${status})`;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = typeof window === "undefined" ? null : window.localStorage.getItem(TOKEN_KEY);
  const headers = {
    ...(init.body ? { "Content-Type": "application/json" } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { ...init, headers });
  } catch {
    throw new ApiError(`Cannot reach the backend at ${API_URL}. Is it running?`);
  }
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(messageFrom(data, res.status));
  return data as T;
}

const post = <T>(path: string, body?: unknown) =>
  request<T>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });

/** Multipart upload through XHR, because fetch cannot report upload progress. */
function upload<T>(path: string, file: File, onProgress?: (fraction: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_URL}${path}`);
    const token = window.localStorage.getItem(TOKEN_KEY);
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded / e.total);
    };
    xhr.onerror = () => reject(new ApiError(`Cannot reach the backend at ${API_URL}. Is it running?`));
    xhr.onload = () => {
      let data: unknown = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status >= 200 && xhr.status < 300) resolve(data as T);
      else reject(new ApiError(messageFrom(data, xhr.status)));
    };
    const form = new FormData();
    form.append("file", file);
    xhr.send(form);
  });
}

export const api = {
  auth: {
    login: (username: string, password: string) =>
      post<{ token: string; expiresAt: number }>("/auth/login", { username, password }),
  },
  accounts: {
    list: () => request<Account[]>("/accounts"),
    save: (input: AccountInput) => post<Account>("/accounts", input),
    verify: (id: string) => post<{ ok: true }>(`/accounts/${id}/verify`),
    remove: (id: string) => request<{ ok: true }>(`/accounts/${id}`, { method: "DELETE" }),
  },
  contacts: {
    list: () => request<ListSummary[]>("/contacts"),
    upload: (file: File, onProgress?: (f: number) => void) => upload<ListSummary>("/contacts/upload", file, onProgress),
    page: (id: string, page: number, pageSize = 100) =>
      request<ContactsPage>(`/contacts/${id}?page=${page}&pageSize=${pageSize}`),
    range: (id: string, from: number, to: number, skipAlreadySent: boolean) =>
      request<RangeStats>(`/contacts/${id}/range?from=${from}&to=${to}&skipAlreadySent=${skipAlreadySent}`),
    remove: (id: string) => request<{ ok: true }>(`/contacts/${id}`, { method: "DELETE" }),
  },
  attachments: {
    list: () => request<Attachment[]>("/attachments"),
    upload: (file: File, onProgress?: (f: number) => void) => upload<Attachment>("/attachments", file, onProgress),
    remove: (id: string) => request<{ ok: true }>(`/attachments/${id}`, { method: "DELETE" }),
  },
  campaigns: {
    list: () => request<Campaign[]>("/campaigns"),
    get: (id: string) => request<Campaign>(`/campaigns/${id}`),
    start: (input: CampaignInput) => post<Campaign>("/campaigns", input),
    cancel: (id: string) => post<Campaign>(`/campaigns/${id}/cancel`),
    sendTest: (input: EmailContent & { to: string }) => post<{ ok: true; messageId: string }>("/campaigns/test", input),
  },
};

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
