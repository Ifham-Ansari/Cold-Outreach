import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { del, get, head } from '@vercel/blob';
import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { collection, withoutMongoId } from '../common/database.js';

export type AttachmentKind = 'document' | 'video';

export interface Attachment {
  id: string;
  kind: AttachmentKind;
  originalName: string;
  mimeType: string;
  size: number;
  uploadedAt: string;
  /** Private Vercel Blob URL; only readable with the store's token. */
  url: string;
}

export interface AttachmentFile {
  filename: string;
  content: Buffer;
  contentType: string;
}

export const ALLOWED_EXTENSIONS: Record<AttachmentKind, string[]> = {
  document: ['.pdf', '.doc', '.docx', '.ppt', '.pptx', '.xls', '.xlsx', '.txt', '.rtf', '.odt'],
  video: ['.mp4', '.mov', '.webm', '.m4v', '.avi', '.mkv'],
};

/**
 * Gmail and Zoho cap a whole message at ~25 MB, and attachments grow by a
 * third when base64-encoded, so 18 MB raw is the safe maximum.
 */
export const MAX_ATTACHMENT_BYTES = 18 * 1024 * 1024;

export function attachmentKindFor(fileName: string): AttachmentKind | null {
  const ext = extname(fileName).toLowerCase();
  if (ALLOWED_EXTENSIONS.video.includes(ext)) return 'video';
  if (ALLOWED_EXTENSIONS.document.includes(ext)) return 'document';
  return null;
}

export function unsupportedTypeMessage() {
  const allowed = [...ALLOWED_EXTENSIONS.document, ...ALLOWED_EXTENSIONS.video].join(', ');
  return `Unsupported file type. Allowed: ${allowed}`;
}

/** A warm function instance sends many emails with the same file; download it once. */
let downloaded: { url: string; content: Promise<Buffer> } | null = null;

@Injectable()
export class AttachmentsService {
  private get attachments() {
    return collection<Attachment>('attachments');
  }

  async list(): Promise<Attachment[]> {
    const attachments = await this.attachments.find().sort({ uploadedAt: -1 }).toArray();
    return attachments.map(withoutMongoId);
  }

  /** The attachments that still exist among `ids`. */
  async findMany(ids: string[]): Promise<Attachment[]> {
    if (ids.length === 0) return [];
    const attachments = await this.attachments.find({ _id: { $in: ids } }).toArray();
    return attachments.map(withoutMongoId);
  }

  async get(id: string): Promise<Attachment> {
    const attachment = await this.attachments.findOne({ _id: id });
    if (!attachment) throw new NotFoundException('Attachment not found. Upload it again.');
    return withoutMongoId(attachment);
  }

  /** Saves a file the browser has already uploaded to Vercel Blob. */
  async register(url: string, originalName: string): Promise<Attachment> {
    const kind = attachmentKindFor(originalName);
    // head() only succeeds for blobs in this project's store.
    const blob = await head(url).catch(() => {
      throw new BadRequestException('The uploaded file could not be found. Upload it again.');
    });
    if (!kind || blob.size > MAX_ATTACHMENT_BYTES) {
      await del(blob.url);
      throw new BadRequestException(kind ? 'Attachments must be 18 MB or smaller.' : unsupportedTypeMessage());
    }

    const id = randomUUID();
    const attachment: Attachment = {
      id,
      kind,
      originalName,
      mimeType: blob.contentType,
      size: blob.size,
      uploadedAt: new Date().toISOString(),
      url: blob.url,
    };
    await this.attachments.insertOne({ _id: id, ...attachment });
    return attachment;
  }

  async file(attachment: Attachment): Promise<AttachmentFile> {
    let entry = downloaded;
    if (entry?.url !== attachment.url) {
      const current = { url: attachment.url, content: download(attachment.url) };
      current.content.catch(() => {
        if (downloaded === current) downloaded = null;
      });
      downloaded = entry = current;
    }
    return {
      filename: attachment.originalName,
      content: await entry.content,
      contentType: attachment.mimeType,
    };
  }

  async remove(id: string): Promise<void> {
    const attachment = await this.get(id);
    await del(attachment.url);
    await this.attachments.deleteOne({ _id: id });
  }
}

async function download(url: string): Promise<Buffer> {
  const result = await get(url, { access: 'private' });
  if (result?.statusCode !== 200) throw new Error('The attachment file is missing from storage. Upload it again.');
  return Buffer.from(await new Response(result.stream).arrayBuffer());
}
