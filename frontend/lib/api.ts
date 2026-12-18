import { upload as uploadToBlob } from "@vercel/blob/client";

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
  /** The sender's name. */
  fromName: string;
  host?: string;
  port?: number;
  secure?: boolean;
}

export type RowStatus = "pending" | "sent" | "followup_1" | "followup_2" | "followup_3" | "followup_4" | "followup_5" | "completed" | "replied" | "failed" | "unsubscribed";

/** The outreach sequence, in order. */
export const CAMPAIGN_STEPS = ["initial", "followup_1", "followup_2", "followup_3", "followup_4", "followup_5"] as const;
export type CampaignStep = (typeof CAMPAIGN_STEPS)[number];

/**
 * The emails written for the sequence: two versions of the initial email, meant
 * for different days of the week, then the five follow-ups. Both versions are the
 * `initial` step, so a lead gets one of them, never both.
 */
export const EMAIL_KEYS = ["initial", "initial_2", "followup_1", "followup_2", "followup_3", "followup_4", "followup_5"] as const;
export type EmailKey = (typeof EMAIL_KEYS)[number];

export interface StepRecord {
  status: "sending" | "sent" | "failed";
  campaignId: string | null;
  attemptedAt: string | null;
  sentAt: string | null;
  error: string | null;
}

export interface ContactRow {
  row: number;
  businessName: string;
  location: string;
  email: string;
  valid: boolean;
  extraData?: Record<string, string>;
  status: RowStatus;
  currentStage?: string | null;
  nextFollowupAt?: string | null;
  steps?: Partial<Record<CampaignStep, StepRecord>>;
  lastAttemptAt: string | null;
  error: string | null;
  /** Deleted: an empty slot that keeps the other rows' numbers. Never listed. */
  deleted?: boolean;
  /** Set on the Leads page. */
  outcome?: LeadOutcome | null;
}

/**
 * How a lead turned out, set on the Leads page. Won, lost, not interested and out
 * of campaign take the lead out of the campaign (no emails at all); a conversation
 * also marks the lead replied. Replied is its own column there.
 */
export const LEAD_OUTCOMES = ["conversation", "won", "lost", "not_interested", "out_of_campaign"] as const;
export type LeadOutcome = (typeof LEAD_OUTCOMES)[number];

/** One lead on the Leads page, with the file and sender it belongs to. */
export interface LeadListRow {
  listId: string;
  fileName: string;
  senderId: string | null;
  row: number;
  businessName: string;
  location: string;
  email: string;
  valid: boolean;
  status: RowStatus;
  stage: LeadStage;
  /** Marked replied, here or on the sender's Assigned leads page. */
  replied: boolean;
  outcome: LeadOutcome | null;
  lastSentAt: string | null;
}

export interface LeadsPage {
  page: number;
  pageSize: number;
  totalPages: number;
  /** Leads matching the search and every filter. */
  matching: number;
  /** Leads matching everything but the outcome filter, in total and per outcome. */
  counts: Record<LeadOutcome | "all" | "none", number>;
  /** Leads matching everything but the replied filter, replied or not. */
  repliedCounts: { yes: number; no: number };
  rows: LeadListRow[];
}

/** The dashboard's numbers, across every lead of every file. */
export interface LeadStats {
  totals: {
    leads: number;
    /** Leads that were sent the initial email. */
    emailed: number;
    replied: number;
    conversation: number;
    won: number;
    lost: number;
    notInterested: number;
    outOfCampaign: number;
    unsubscribed: number;
  };
  /** Leads that were sent each email of the sequence. */
  steps: { step: CampaignStep; sent: number }[];
  /** Emails sent per day, oldest first, in this browser's time zone. `date` is YYYY-MM-DD. */
  daily: { date: string; initial: number; followups: number }[];
}

/** Counts for a group of leads on the Analytics page. */
export interface AnalyticsCounts {
  leads: number;
  /** Leads that were sent the initial email. */
  emailed: number;
  replied: number;
  conversation: number;
  won: number;
  lost: number;
  notInterested: number;
  outOfCampaign: number;
  unsubscribed: number;
  /** Leads without a valid email address. */
  invalid: number;
  /** Emails sent, the initial one and follow-ups. */
  emailsSent: number;
  followupsSent: number;
  /** Emails whose last attempt failed and that haven't been sent since. */
  failed: number;
}

/** Everything the Analytics page shows, across every lead of every file. */
export interface LeadAnalytics {
  totals: AnalyticsCounts;
  steps: { step: CampaignStep; sent: number; failed: number }[];
  /** The leads marked replied, split by their outcome; the buckets add up to `replied`. */
  afterReply: {
    replied: number;
    won: number;
    conversation: number;
    lost: number;
    notInterested: number;
    outOfCampaign: number;
    noOutcome: number;
    /** Leads with an outcome that aren't marked replied, so aren't counted in the split. */
    outcomeWithoutReply: number;
  };
  /** Replied leads by the last email they had been sent; `none` for leads marked replied before any email. */
  repliesByLastStep: { step: CampaignStep | "none"; replied: number }[];
  bySender: ({ senderId: string | null; files: number } & AnalyticsCounts)[];
  byFile: ({ listId: string; fileName: string; senderId: string | null; uploadedAt: string } & AnalyticsCounts)[];
  /** Emails sent per day, oldest first, in this browser's time zone. `date` is YYYY-MM-DD. */
  daily: { date: string; initial: number; followups: number }[];
}

export interface LeadsFilter {
  search?: string;
  /** An outcome, or `none` for leads without one. */
  outcome?: LeadOutcome | "none";
  replied?: "yes" | "no";
  stage?: LeadFilterStage;
  /** A sender id, or `none` for files without a sender. */
  senderId?: string;
  listId?: string;
}

/** Where a lead is in the sequence, for the Import Leads filter: the furthest email it has received. */
export const LEAD_STAGES = ["not_sent", "sent", "followup_1", "followup_2", "followup_3", "followup_4", "followup_5"] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];
/** Sequence stages plus delivery failures that can be retried. */
export const LEAD_FILTER_STAGES = [...LEAD_STAGES, "failed"] as const;
export type LeadFilterStage = (typeof LEAD_FILTER_STAGES)[number];

export interface ListSummary {
  id: string;
  fileName: string;
  sheetName: string;
  uploadedAt: string;
  headers: { businessName: string | null; location: string | null; email: string; columns?: string[] };
  assignedSenderId: string | null;
  assignedAt: string | null;
  /** Row slots, including deleted rows, so row numbers and ranges stay the same. */
  total: number;
  valid: number;
  sent: number;
  failed: number;
  deleted?: number;
}

export type LeadState = "not_started" | "waiting" | "ready" | "sending" | "completed" | "failed" | "skipped" | "replied" | "unsubscribed";

/** Where one lead stands in the sequence, worked out by the server. */
export interface LeadProgress {
  state: LeadState;
  label: string;
  lastStep: CampaignStep | null;
  lastSentAt: string | null;
  nextStep: CampaignStep | null;
  dueAt: string | null;
  eligible: boolean;
  note: string | null;
}

export type StepStatus = "not_started" | "ready" | "sending" | "waiting" | "sent" | "completed";

export interface StepSummary {
  step: CampaignStep;
  label: string;
  delayDays: number | null;
  total: number;
  sent: number;
  remaining: number;
  ready: number;
  waiting: number;
  sending: number;
  failed: number;
  nextDueAt: string | null;
  status: StepStatus;
}

export interface OutreachOverview {
  status: "not_started" | "in_progress" | "completed";
  totalLeads: number;
  contacted: number;
  completed: number;
  currentStep: CampaignStep | null;
  nextStep: CampaignStep | null;
  nextDueAt: string | null;
  readyCount: number;
}

export interface FileProgress {
  id: string;
  fileName: string;
  uploadedAt: string;
  assignedAt: string | null;
  columns: string[];
  area: string | null;
  region: string | null;
  total: number;
  contacted: number;
  remaining: number;
  completed: number;
  ready: number;
  currentStep: CampaignStep | null;
  nextStep: CampaignStep | null;
  nextDueAt: string | null;
  status: OutreachOverview["status"] | "ready" | "sending";
}

export interface ScheduleStep {
  step: CampaignStep;
  label: string;
  delayDays: number | null;
}

export interface AccountOutreach {
  /** Server time, so countdowns follow the server's clock. */
  now: string;
  schedule: ScheduleStep[];
  account: Account;
  overview: OutreachOverview;
  steps: StepSummary[];
  files: FileProgress[];
  campaigns: CampaignSummary[];
}

export interface OutreachIndex {
  now: string;
  schedule: ScheduleStep[];
  accounts: { account: Account; fileCount: number; sending: boolean; overview: OutreachOverview; steps: StepSummary[] }[];
}

export interface EligibleLead {
  listId: string;
  fileName: string;
  row: number;
  businessName: string;
  location: string;
  email: string;
  state: LeadState;
  lastSentAt: string | null;
  dueAt: string | null;
  note: string | null;
}

export interface OutreachFilePage {
  now: string;
  file: FileProgress;
  page: number;
  pageSize: number;
  totalPages: number;
  /** Leads matching the selected campaign-state filter. */
  matching: number;
  rows: (ContactRow & { progress: LeadProgress })[];
}

export interface ContactsPage {
  list: ListSummary;
  page: number;
  pageSize: number;
  totalPages: number;
  /** Leads matching the search and status. */
  matching: number;
  /** Leads matching the search, in total and at each status. */
  counts: Record<LeadFilterStage | "all", number>;
  rows: ContactRow[];
}

export interface RangeStats {
  total: number;
  toSend: number;
  invalid: number;
  alreadySent: number;
  duplicates: number;
  unsubscribed?: number;
  deleted?: number;
  outOfCampaign?: number;
}

export type AttachmentKind = "document" | "video";
export type AttachmentChoice = "none" | AttachmentKind;

/** An email being written, as saved in the database. */
export interface EmailTemplate {
  subject: string;
  body: string;
  attachmentChoice: AttachmentChoice;
  /** Null when none was picked, or the saved one was deleted. */
  attachment: Attachment | null;
}

export type EmailTemplateInput = Omit<EmailTemplate, "attachment"> & { attachmentId: string | null };

export interface AccountTemplate {
  steps: Record<EmailKey, EmailTemplate>;
  delaySeconds: number | null;
  updatedAt: string;
}

export interface CampaignsTemplate extends EmailTemplate {
  delaySeconds: number | null;
  skipAlreadySent: boolean | null;
  updatedAt: string;
}

/** `exists` is false until something has been saved. */
export interface SavedTemplate<T> {
  exists: boolean;
  template: T | null;
}

export interface Attachment {
  id: string;
  kind: AttachmentKind;
  originalName: string;
  mimeType: string;
  size: number;
  uploadedAt: string;
}

/** `scheduled` and `paused` are only used by bulk sends from the Bulk Send page. */
export type CampaignStatus = "scheduled" | "running" | "paused" | "completed" | "cancelled" | "stopped" | "interrupted";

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
  /** Step of the sequence this campaign sends. */
  step: CampaignStep;
  /** Which written email it sends, when that isn't simply `step` (`initial_2`: the second version of the initial email). */
  email?: EmailKey;
  /** Row range when started from the Campaigns page; null when leads were picked on a sender's page. */
  fromRow: number | null;
  toRow: number | null;
  subject: string;
  campaignName: string;
  attachmentName: string | null;
  delaySeconds: number;
  status: CampaignStatus;
  /** Cancel was clicked; the campaign stops before its next email. */
  cancelRequested: boolean;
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
  /** Started from the Bulk Send page. */
  bulk?: boolean;
  /** Bulk sends: when sending starts. */
  startAt?: string | null;
}

export type BulkStatus = "ready" | "scheduled" | "waiting" | "sending" | "paused" | "completed" | "failed";

export interface BulkFile {
  id: string;
  fileName: string;
  rows: number;
  /** Per step: every row up to this one has been handled (0 before the first bulk send). */
  lastSentRows: Record<CampaignStep, number>;
}

/** A sender's Bulk Send settings, as last used. */
export interface BulkSettings {
  listId: string | null;
  /** Either version of the initial email, or a follow-up. */
  step: EmailKey;
  startAt: string | null;
  delaySeconds: number;
  fromRow: number;
  toRow: number;
  updatedAt: string;
}

/** A campaign as lists and live updates show it; only one campaign's own page loads its log, subject and body. */
export type CampaignSummary = Omit<Campaign, "log" | "subject" | "body">;

export interface BulkSender {
  account: Account;
  files: BulkFile[];
  assignedLeads: number;
  settings: BulkSettings | null;
  defaultDelaySeconds: number;
  /** The sender's newest bulk send; every row up to `processedThrough` has been handled. */
  campaign: (CampaignSummary & { processedThrough: number }) | null;
  status: BulkStatus;
  /** Another campaign this sender is sending right now; a bulk send waits for it. */
  busyWith: string | null;
  /** Free-text notes about the sender, written on the Bulk Send page. */
  notes: string;
}

export interface BulkOverview {
  now: string;
  senders: BulkSender[];
}

export interface BulkTarget {
  listId: string;
  /** Either version of the initial email, or a follow-up. */
  step: EmailKey;
  fromRow: number;
  toRow: number;
  /** Null to start right away. */
  startAt: string | null;
}

export interface BulkPreview {
  /** The time eligibility was worked out for: the start time, or now. */
  at: string;
  total: number;
  toSend: number;
  skipped: { reason: string; count: number }[];
  /** When the first lead that isn't due yet becomes due. */
  nextDueAt: string | null;
  content: { subject: string; body: string; attachmentName: string | null; source: "sender" | "campaigns" } | null;
  contentError: string | null;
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
  campaignName?: string;
  /** Either version of the initial email (the default) or a follow-up, sent only to leads due for it. */
  email?: EmailKey;
}

export interface StepCampaignInput extends EmailContent {
  step: CampaignStep;
  email?: EmailKey;
  leads: { listId: string; row: number }[];
  delaySeconds: number;
}

export class ApiError extends Error {
  /** HTTP status, or 0 when the backend could not be reached. */
  constructor(message: string, readonly status = 0) {
    super(message);
  }
}

const TOKEN_KEY = "cold-outreach-token";
const authListeners = new Set<() => void>();

// The token lives in sessionStorage, which the browser clears when the tab is
// closed, so closing the page signs the user out. A reload keeps the session.
if (typeof window !== "undefined") {
  // Earlier versions kept the token in localStorage, where it survived closing the browser.
  window.localStorage.removeItem(TOKEN_KEY);
}

export function setAccessToken(token: string | null) {
  if (typeof window === "undefined") return;
  if (token) window.sessionStorage.setItem(TOKEN_KEY, token);
  else window.sessionStorage.removeItem(TOKEN_KEY);
  authListeners.forEach((listener) => listener());
}

export const signOut = () => setAccessToken(null);

/** The saved token, or null when there is none or it has expired. */
function readAccessToken(): string | null {
  if (typeof window === "undefined") return null;
  const token = window.sessionStorage.getItem(TOKEN_KEY);
  // Tokens look like "<username>.<expiresAt unix seconds>.<signature>".
  const expiresAt = Number(token?.split(".").at(-2));
  if (!token || !(expiresAt * 1000 > Date.now())) return null;
  return token;
}

/** The sign-in token, for the live connection (see lib/live). */
export const accessToken = readAccessToken;

export function hasAccessToken() {
  return readAccessToken() !== null;
}

/** Notifies when the user signs in or out in this tab. */
export function subscribeToAuth(listener: () => void) {
  authListeners.add(listener);
  return () => {
    authListeners.delete(listener);
  };
}

/** A rejected token (expired, or the server's AUTH_SECRET changed) sends the user back to sign in. */
function handleUnauthorized(status: number, sentToken: string | null) {
  if (status === 401 && sentToken) signOut();
}

function messageFrom(data: unknown, status: number): string {
  const message = (data as { message?: unknown } | null)?.message;
  if (Array.isArray(message)) return message.join("\n");
  if (typeof message === "string") return message;
  return `Request failed (${status})`;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = readAccessToken();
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
  handleUnauthorized(res.status, token);
  if (!res.ok) throw new ApiError(messageFrom(data, res.status), res.status);
  return data as T;
}

const post = <T>(path: string, body?: unknown) =>
  request<T>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });

/** Saves also finish when the tab is being closed; browsers only allow that for bodies under 64 KB. */
const put = <T>(path: string, body: unknown) => {
  const json = JSON.stringify(body);
  return request<T>(path, { method: "PUT", body: json, keepalive: json.length < 60_000 });
};

/**
 * Sends the file straight from the browser to Vercel Blob (Vercel Functions reject
 * request bodies over 4.5 MB), then saves it as an attachment on the backend.
 */
async function uploadAttachment(file: File, onProgress?: (fraction: number) => void): Promise<Attachment> {
  const token = readAccessToken();
  let url: string;
  try {
    const blob = await uploadToBlob(`attachments/${file.name}`, file, {
      access: "private",
      handleUploadUrl: `${API_URL}/attachments/upload-token`,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      onUploadProgress: ({ percentage }) => onProgress?.(percentage / 100),
    });
    url = blob.url;
  } catch (err) {
    throw new ApiError(`Upload failed: ${errorText(err)}`);
  }
  return post<Attachment>("/attachments", { url, originalName: file.name });
}

/** Multipart upload through XHR, because fetch cannot report upload progress. */
function upload<T>(path: string, file: File, onProgress?: (fraction: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_URL}${path}`);
    const token = readAccessToken();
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
      handleUnauthorized(xhr.status, token);
      if (xhr.status >= 200 && xhr.status < 300) resolve(data as T);
      else reject(new ApiError(messageFrom(data, xhr.status), xhr.status));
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
    /** `search` matches name or email; `status` keeps leads at one stage. */
    page: (id: string, page: number, pageSize = 100, filter: { search?: string; status?: LeadFilterStage | null } = {}) => {
      const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
      if (filter.search?.trim()) query.set("search", filter.search.trim());
      if (filter.status) query.set("status", filter.status);
      return request<ContactsPage>(`/contacts/${id}?${query}`);
    },
    range: (id: string, from: number, to: number, skipAlreadySent: boolean) =>
      request<RangeStats>(`/contacts/${id}/range?from=${from}&to=${to}&skipAlreadySent=${skipAlreadySent}`),
    assignSender: (id: string, accountId: string | null) => post<ListSummary>(`/contacts/${id}/sender`, { accountId }),
    setRowStatus: (id: string, row: number, status: "replied" | "unsubscribed" | "pending") =>
      post<{ ok: true }>(`/contacts/${id}/rows/${row}/status`, { status }),
    remove: (id: string) => request<{ ok: true }>(`/contacts/${id}`, { method: "DELETE" }),
    /** Deletes one lead from the file and the database; other rows keep their numbers. */
    removeRow: (id: string, row: number) => request<ListSummary>(`/contacts/${id}/rows/${row}`, { method: "DELETE" }),
  },
  leads: {
    /** The Analytics page's numbers, with days in this browser's time zone. */
    analytics: (days = 90) => request<LeadAnalytics>(`/leads/analytics?days=${days}&tzOffset=${new Date().getTimezoneOffset()}`),
    /** The dashboard's numbers, with days in this browser's time zone. */
    stats: (days = 30) => request<LeadStats>(`/leads/stats?days=${days}&tzOffset=${new Date().getTimezoneOffset()}`),
    /** Every lead of every file, newest file first. */
    list: (page: number, pageSize: number, filter: LeadsFilter = {}) => {
      const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
      for (const [key, value] of Object.entries(filter)) if (value) query.set(key, String(value).trim());
      return request<LeadsPage>(`/leads?${query}`);
    },
    /** Sets or clears (null) how a lead turned out. */
    /** Marks a lead replied (which stops its follow-ups), or not. */
    setReplied: (listId: string, row: number, replied: boolean) =>
      post<{ replied: boolean; status: RowStatus }>(`/leads/${listId}/${row}/replied`, { replied }),
    setOutcome: (listId: string, row: number, outcome: LeadOutcome | null) =>
      post<{ outcome: LeadOutcome | null; status: RowStatus }>(`/leads/${listId}/${row}/outcome`, { outcome }),
  },
  attachments: {
    list: () => request<Attachment[]>("/attachments"),
    upload: uploadAttachment,
    remove: (id: string) => request<{ ok: true }>(`/attachments/${id}`, { method: "DELETE" }),
  },
  campaigns: {
    list: () => request<CampaignSummary[]>("/campaigns"),
    get: (id: string) => request<Campaign>(`/campaigns/${id}`),
    start: (input: CampaignInput) => post<Campaign>("/campaigns", input),
    /** Sends one step of the sequence to leads picked on a sender's page. */
    startStep: (input: StepCampaignInput) => post<Campaign>("/campaigns/step", input),
    cancel: (id: string) => post<Campaign>(`/campaigns/${id}/cancel`),
    pause: (id: string) => post<Campaign>(`/campaigns/${id}/pause`),
    resume: (id: string) => post<Campaign>(`/campaigns/${id}/resume`),
    /** `sample` is the lead whose data filled in the placeholders, or null when there is no lead file yet. */
    sendTest: (input: EmailContent & { to: string; listId?: string | null }) =>
      post<{ ok: true; messageId: string; sample: { fileName: string; row: number; name: string } | null }>("/campaigns/test", input),
  },
  bulk: {
    overview: () => request<BulkOverview>("/bulk-send"),
    preview: (accountId: string, { startAt, ...target }: BulkTarget) => {
      const query = new URLSearchParams({ listId: target.listId, step: target.step, fromRow: String(target.fromRow), toRow: String(target.toRow) });
      if (startAt) query.set("startAt", startAt);
      return request<BulkPreview>(`/bulk-send/${accountId}/preview?${query}`);
    },
    saveNotes: (accountId: string, notes: string) => put<{ notes: string }>(`/bulk-send/${accountId}/notes`, { notes }),
    /** Starts or schedules the bulk send; the backend sends it and pushes its progress (see lib/live). */
    start: (accountId: string, input: BulkTarget & { delaySeconds: number }) => post<Campaign>(`/bulk-send/${accountId}/start`, input),
  },
  templates: {
    campaigns: () => request<SavedTemplate<CampaignsTemplate>>("/templates/campaigns"),
    saveCampaigns: (input: EmailTemplateInput & { delaySeconds?: number; skipAlreadySent?: boolean }) =>
      put<SavedTemplate<CampaignsTemplate>>("/templates/campaigns", input),
    account: (accountId: string) => request<SavedTemplate<AccountTemplate>>(`/templates/accounts/${accountId}`),
    saveAccount: (accountId: string, input: { steps: Record<EmailKey, EmailTemplateInput>; delaySeconds?: number }) =>
      put<SavedTemplate<AccountTemplate>>(`/templates/accounts/${accountId}`, input),
  },
  outreach: {
    index: () => request<OutreachIndex>("/outreach"),
    account: (accountId: string) => request<AccountOutreach>(`/outreach/${accountId}`),
    eligible: (accountId: string, step: CampaignStep) =>
      request<{ now: string; step: CampaignStep; leads: EligibleLead[] }>(`/outreach/${accountId}/eligible?step=${step}`),
    failed: (accountId: string, step: CampaignStep) =>
      request<{ now: string; step: CampaignStep; leads: EligibleLead[] }>(`/outreach/${accountId}/failed?step=${step}`),
    file: (accountId: string, listId: string, page: number, pageSize = 100, state?: "failed") => {
      const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
      if (state) query.set("state", state);
      return request<OutreachFilePage>(`/outreach/${accountId}/files/${listId}?${query}`);
    },
  },
};

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
