import { Injectable, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { rm } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { readJsonFile, writeJsonFile } from '../common/json-file.js';
import { DATA_DIR, UPLOADS_DIR } from '../common/paths.js';

export type AttachmentKind = 'document' | 'video';

export interface Attachment {
  id: string;
  kind: AttachmentKind;
  originalName: string;
  storedName: string;
  mimeType: string;
  size: number;
  uploadedAt: string;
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

@Injectable()
export class AttachmentsService implements OnModuleInit {
  private readonly file = join(DATA_DIR, 'attachments.json');
  private attachments: Attachment[] = [];

  async onModuleInit() {
    this.attachments = await readJsonFile<Attachment[]>(this.file, []);
  }

  list(): Attachment[] {
    return [...this.attachments].sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
  }

  get(id: string): Attachment {
    const attachment = this.attachments.find((a) => a.id === id);
    if (!attachment) throw new NotFoundException('Attachment not found. Upload it again.');
    return attachment;
  }

  filePath(attachment: Attachment): string {
    return join(UPLOADS_DIR, attachment.storedName);
  }

  async register(file: Express.Multer.File): Promise<Attachment> {
    const attachment: Attachment = {
      id: file.filename.replace(/\.[^.]+$/, ''),
      kind: attachmentKindFor(file.originalname)!,
      originalName: file.originalname,
      storedName: file.filename,
      mimeType: file.mimetype,
      size: file.size,
      uploadedAt: new Date().toISOString(),
    };
    this.attachments.push(attachment);
    await writeJsonFile(this.file, this.attachments);
    return attachment;
  }

  async remove(id: string): Promise<void> {
    const attachment = this.get(id);
    this.attachments = this.attachments.filter((a) => a.id !== id);
    await writeJsonFile(this.file, this.attachments);
    await rm(this.filePath(attachment), { force: true });
  }
}
