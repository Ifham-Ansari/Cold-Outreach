import { Injectable } from '@nestjs/common';
import { AccountsService } from '../accounts/accounts.service.js';
import { type Attachment, AttachmentsService } from '../attachments/attachments.service.js';
import { EMAIL_KEYS, type EmailKey } from '../campaigns/sequence.js';
import { collection } from '../common/database.js';
import type { AccountTemplateDto, AttachmentChoice, CampaignsTemplateDto, EmailTemplateDto } from './dto/save-template.dto.js';

interface StoredEmail {
  subject: string;
  body: string;
  attachmentChoice: AttachmentChoice;
  attachmentId: string | null;
}

interface StoredAccountTemplate {
  accountId: string;
  /** Senders saved before the second initial email existed don't have `initial_2`. */
  steps: Partial<Record<EmailKey, StoredEmail>>;
  delaySeconds: number | null;
  updatedAt: string;
}

interface StoredCampaignsTemplate extends StoredEmail {
  delaySeconds: number | null;
  skipAlreadySent: boolean | null;
  updatedAt: string;
}

/** A saved email with its attachment looked up; null when the attachment was deleted. */
export type EmailTemplate = Omit<StoredEmail, 'attachmentId'> & { attachment: Attachment | null };

const CAMPAIGNS_ID = 'campaigns';
const accountDocId = (accountId: string) => `account:${accountId}`;

/** The emails being written, saved in the database so they're the same on every device. */
@Injectable()
export class TemplatesService {
  constructor(
    private readonly accounts: AccountsService,
    private readonly attachments: AttachmentsService,
  ) {}

  private get accountTemplates() {
    return collection<StoredAccountTemplate>('email_templates');
  }

  private get campaignsTemplates() {
    return collection<StoredCampaignsTemplate>('email_templates');
  }

  async account(accountId: string) {
    await this.accounts.get(accountId);
    const saved = await this.accountTemplates.findOne({ _id: accountDocId(accountId) });
    if (!saved) return { exists: false, template: null };
    const attachments = await this.attachmentsById(EMAIL_KEYS.map((key) => saved.steps[key]?.attachmentId));
    return {
      exists: true,
      template: {
        steps: Object.fromEntries(
          EMAIL_KEYS.map((key) => [key, withAttachment(saved.steps[key] ?? EMPTY_EMAIL, attachments)]),
        ) as Record<EmailKey, EmailTemplate>,
        delaySeconds: saved.delaySeconds,
        updatedAt: saved.updatedAt,
      },
    };
  }

  async saveAccount(accountId: string, dto: AccountTemplateDto) {
    await this.accounts.get(accountId);
    // Each email is set on its own, so one left out of the save keeps its saved version.
    const steps = Object.fromEntries(
      EMAIL_KEYS.filter((key) => dto.steps[key]).map((key) => [`steps.${key}`, toStored(dto.steps[key]!)]),
    );
    await this.accountTemplates.updateOne(
      { _id: accountDocId(accountId) },
      upsertFields({ accountId, ...steps, updatedAt: new Date().toISOString() }, { delaySeconds: dto.delaySeconds }),
      { upsert: true },
    );
    return this.account(accountId);
  }

  async campaigns() {
    const saved = await this.campaignsTemplates.findOne({ _id: CAMPAIGNS_ID });
    if (!saved) return { exists: false, template: null };
    const attachments = await this.attachmentsById([saved.attachmentId]);
    return {
      exists: true,
      template: {
        ...withAttachment(saved, attachments),
        delaySeconds: saved.delaySeconds,
        skipAlreadySent: saved.skipAlreadySent,
        updatedAt: saved.updatedAt,
      },
    };
  }

  async saveCampaigns(dto: CampaignsTemplateDto) {
    await this.campaignsTemplates.updateOne(
      { _id: CAMPAIGNS_ID },
      upsertFields(
        { ...toStored(dto), updatedAt: new Date().toISOString() },
        { delaySeconds: dto.delaySeconds, skipAlreadySent: dto.skipAlreadySent },
      ),
      { upsert: true },
    );
    return this.campaigns();
  }

  private async attachmentsById(ids: (string | null | undefined)[]) {
    const found = await this.attachments.findMany([...new Set(ids.filter((id): id is string => Boolean(id)))]);
    return new Map(found.map((attachment) => [attachment.id, attachment]));
  }
}

/**
 * Sets `fields`, plus each optional field that was sent. An optional field left out
 * (e.g. the delay while its input holds an invalid value) keeps its saved value, or null.
 */
function upsertFields(fields: Record<string, unknown>, optional: Record<string, unknown>) {
  const sent = Object.entries(optional).filter(([, value]) => value !== undefined);
  const missing = Object.entries(optional).filter(([, value]) => value === undefined);
  return {
    $set: { ...fields, ...Object.fromEntries(sent) },
    ...(missing.length ? { $setOnInsert: Object.fromEntries(missing.map(([key]) => [key, null])) } : {}),
  };
}

const EMPTY_EMAIL: StoredEmail = { subject: '', body: '', attachmentChoice: 'none', attachmentId: null };

function toStored(email: EmailTemplateDto): StoredEmail {
  return {
    subject: email.subject,
    body: email.body,
    attachmentChoice: email.attachmentChoice,
    attachmentId: email.attachmentChoice === 'none' ? null : (email.attachmentId ?? null),
  };
}

function withAttachment({ subject, body, attachmentChoice, attachmentId }: StoredEmail, attachments: Map<string, Attachment>): EmailTemplate {
  return { subject, body, attachmentChoice, attachment: attachmentId ? (attachments.get(attachmentId) ?? null) : null };
}
