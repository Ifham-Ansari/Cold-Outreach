import {
  api,
  EMAIL_KEYS,
  type AccountTemplate,
  type AttachmentChoice,
  type CampaignStep,
  type CampaignsTemplate,
  type EmailKey,
  type EmailTemplate,
  type EmailTemplateInput,
} from "./api";

export type { AttachmentChoice };

/** Subject, body and attachment of one email. */
export type StepContent = EmailTemplate;

/** The email on the Campaigns page. */
export interface Draft extends StepContent {
  delaySeconds: number;
  skipAlreadySent: boolean;
}

/** A sender page's emails (both versions of the initial email and the follow-ups), and its pause between emails. */
export interface AccountDraft {
  steps: Record<EmailKey, StepContent>;
  delaySeconds: number;
}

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

const EMPTY_STEP: StepContent = { subject: "", body: "", attachmentChoice: "none", attachment: null };

export function draftFromTemplate(template: CampaignsTemplate | null): Draft {
  if (!template) return DEFAULT_DRAFT;
  return {
    subject: template.subject,
    body: template.body,
    attachmentChoice: template.attachmentChoice,
    attachment: template.attachment,
    delaySeconds: template.delaySeconds ?? DEFAULT_DRAFT.delaySeconds,
    skipAlreadySent: template.skipAlreadySent ?? DEFAULT_DRAFT.skipAlreadySent,
  };
}

/** A sender's saved emails, or, before anything is saved, its initial email starting from the Campaigns page email. */
export function accountDraftFromTemplate(template: AccountTemplate | null, campaigns: Draft): AccountDraft {
  if (template) return { steps: template.steps, delaySeconds: template.delaySeconds ?? campaigns.delaySeconds };
  return newAccountDraft(campaigns, []);
}

export function campaignsInput(draft: Draft) {
  return {
    ...templateInput(draft),
    delaySeconds: validDelay(draft.delaySeconds),
    skipAlreadySent: draft.skipAlreadySent,
  };
}

export function accountInput(draft: AccountDraft) {
  return {
    steps: Object.fromEntries(EMAIL_KEYS.map((key) => [key, templateInput(draft.steps[key])])) as Record<EmailKey, EmailTemplateInput>,
    delaySeconds: validDelay(draft.delaySeconds),
  };
}

function templateInput({ subject, body, attachmentChoice, attachment }: StepContent): EmailTemplateInput {
  return { subject, body, attachmentChoice, attachmentId: attachmentChoice === "none" ? null : (attachment?.id ?? null) };
}

/** Left out of a save while the field holds an invalid value, so the saved value is kept. */
function validDelay(seconds: number): number | undefined {
  return Number.isInteger(seconds) && seconds >= 5 && seconds <= 600 ? seconds : undefined;
}

function newAccountDraft(initial: Draft, followups: { stage: CampaignStep; subject?: string; body?: string }[]): AccountDraft {
  const steps = Object.fromEntries(EMAIL_KEYS.map((key) => [key, EMPTY_STEP])) as Record<EmailKey, StepContent>;
  steps.initial = { subject: initial.subject, body: initial.body, attachmentChoice: initial.attachmentChoice, attachment: initial.attachment };
  for (const followup of followups) {
    if (followup.stage in steps) steps[followup.stage] = { ...EMPTY_STEP, subject: followup.subject ?? "", body: followup.body ?? "" };
  }
  return { steps, delaySeconds: initial.delaySeconds };
}

// Earlier versions kept drafts in this browser's localStorage. They are moved to
// the database once, then removed from the browser.
const LEGACY_KEY = "cold-outreach:draft";

type LegacyDraft = Partial<Draft> & { followups?: { stage: CampaignStep; subject?: string; body?: string }[] };

let migration: Promise<void> | null = null;

/** Resolves once drafts left in this browser by an earlier version are in the database. Safe to call often. */
export function browserDraftsMigrated(): Promise<void> {
  migration ??= migrateBrowserDrafts();
  return migration;
}

async function migrateBrowserDrafts() {
  let keys: string[];
  try {
    keys = Object.keys(window.localStorage).filter((key) => key === LEGACY_KEY || key.startsWith(`${LEGACY_KEY}:`));
  } catch {
    return;
  }
  if (keys.length === 0) return;
  const read = <T,>(key: string): T | null => {
    try {
      return JSON.parse(window.localStorage.getItem(key) ?? "null") as T | null;
    } catch {
      return null;
    }
  };

  try {
    const legacy = read<LegacyDraft>(LEGACY_KEY);
    const campaigns = legacy ? { ...DEFAULT_DRAFT, ...legacy } : DEFAULT_DRAFT;
    if (legacy && !(await api.templates.campaigns()).exists) await api.templates.saveCampaigns(campaignsInput(campaigns));

    // Follow-up text from the old follow-up editor starts every sender that has nothing saved yet.
    const followups = (legacy?.followups ?? []).filter((followup) => followup.subject || followup.body);
    const accountIds = new Set(keys.filter((key) => key !== LEGACY_KEY).map((key) => key.slice(LEGACY_KEY.length + 1)));
    if (followups.length) (await api.accounts.list()).forEach((account) => accountIds.add(account.id));

    for (const accountId of accountIds) {
      // The sender may have been removed since.
      const saved = await api.templates.account(accountId).catch(() => null);
      if (!saved || saved.exists) continue;
      const stored = read<Partial<AccountDraft>>(`${LEGACY_KEY}:${accountId}`);
      const draft = stored?.steps
        ? { steps: { ...newAccountDraft(campaigns, []).steps, ...stored.steps }, delaySeconds: stored.delaySeconds ?? campaigns.delaySeconds }
        : newAccountDraft(campaigns, followups);
      await api.templates.saveAccount(accountId, accountInput(draft));
    }
    keys.forEach((key) => window.localStorage.removeItem(key));
  } catch {
    // Left in the browser and tried again next time the dashboard opens.
    migration = null;
  }
}
