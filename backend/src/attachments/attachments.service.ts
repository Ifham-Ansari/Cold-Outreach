import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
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

const logger = new Logger('Attachments');

/**
 * Senders send many emails with the same few files; each is downloaded once and
 * kept, the most recently used last. Several senders with different attachments
 * don't push each other's file out. At most 5 × 18 MB in memory.
 */
const MAX_CACHED_ATTACHMENTS = 5;
const downloads = new Map<string, Promise<Buffer>>();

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
    logger.log(`Uploaded ${originalName} (${(blob.size / 1024 / 1024).toFixed(1)} MB)`);
    return attachment;
  }

  async file(attachment: Attachment): Promise<AttachmentFile> {
    const { url } = attachment;
    let content = downloads.get(url);
    if (content) {
      downloads.delete(url);
    } else {
      const started = download(url);
      started.catch(() => {
        if (downloads.get(url) === started) downloads.delete(url);
      });
      content = started;
    }
    downloads.set(url, content);
    while (downloads.size > MAX_CACHED_ATTACHMENTS) downloads.delete(downloads.keys().next().value!);
    return {
      filename: attachment.originalName,
      content: await content,
      contentType: attachment.mimeType,
    };
  }

  async remove(id: string): Promise<void> {
    const attachment = await this.get(id);
    await del(attachment.url);
    downloads.delete(attachment.url);
    await this.attachments.deleteOne({ _id: id });
  }
}

async function download(url: string): Promise<Buffer> {
  const startedAt = Date.now();
  const result = await get(url, { access: 'private' });
  if (result?.statusCode !== 200) throw new Error('The attachment file is missing from storage. Upload it again.');
  const content = Buffer.from(await new Response(result.stream).arrayBuffer());
  logger.log(`Downloaded attachment from storage (${(content.length / 1024 / 1024).toFixed(1)} MB) in ${Date.now() - startedAt}ms`);
  return content;
}
