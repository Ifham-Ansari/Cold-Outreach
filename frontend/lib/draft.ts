import type { Attachment } from "./api";

export type AttachmentChoice = "none" | "document" | "video";

export interface Draft {
  subject: string;
  body: string;
  attachmentChoice: AttachmentChoice;
  attachment: Attachment | null;
  delaySeconds: number;
  skipAlreadySent: boolean;
}

const STORAGE_KEY = "cold-outreach:draft";

export const DEFAULT_DRAFT: Draft = {
  subject: "Quick idea for {{business_name|your business}}",
  body: `Hi {{business_name|there}},

I came across your business in {{location}} and put together a quick 1-minute video for you — it's attached to this email.

Would you be open to a short call this week?

Best regards,
Ifham
Brandwings
https://brandwings.online`,
  attachmentChoice: "video",
  attachment: null,
  delaySeconds: 30,
  skipAlreadySent: true,
};

/** Only runs in the browser (the dashboard is rendered client-side). */
export function loadDraft(): Draft {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    return saved ? { ...DEFAULT_DRAFT, ...(JSON.parse(saved) as Partial<Draft>) } : DEFAULT_DRAFT;
  } catch {
    return DEFAULT_DRAFT;
  }
}

export function saveDraft(draft: Draft) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
  } catch {}
}
