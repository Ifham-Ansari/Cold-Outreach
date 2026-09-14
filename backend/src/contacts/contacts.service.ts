import {
  BadRequestException,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { deleteJsonFile, readJsonFile, writeJsonFile } from '../common/json-file.js';
import { LISTS_DIR } from '../common/paths.js';
import { parseContactsWorkbook, type ParsedSheet } from './xlsx-parser.js';

export type RowStatus = 'pending' | 'sent' | 'failed';

export interface ContactRow {
  /** 1-based position in the uploaded list; this is what ranges refer to. */
  row: number;
  businessName: string;
  location: string;
  email: string;
  valid: boolean;
  status: RowStatus;
  lastAttemptAt: string | null;
  error: string | null;
}

export interface ContactList {
  id: string;
  fileName: string;
  sheetName: string;
  uploadedAt: string;
  headers: ParsedSheet['headers'];
  rows: ContactRow[];
}

export type ListSummary = Omit<ContactList, 'rows'> & {
  total: number;
  valid: number;
  sent: number;
  failed: number;
};

export interface PlannedRow {
  contact: ContactRow;
  action: 'send' | 'skip';
  reason: string | null;
}

@Injectable()
export class ContactsService implements OnModuleInit {
  private readonly lists = new Map<string, ContactList>();

  async onModuleInit() {
    await mkdir(LISTS_DIR, { recursive: true });
    for (const name of await readdir(LISTS_DIR)) {
      if (!name.endsWith('.json')) continue;
      const list = await readJsonFile<ContactList | null>(join(LISTS_DIR, name), null);
      if (list) this.lists.set(list.id, list);
    }
  }

  async importWorkbook(fileName: string, buffer: Buffer): Promise<ListSummary> {
    const parsed = await parseContactsWorkbook(buffer);
    const list: ContactList = {
      id: randomUUID(),
      fileName,
      sheetName: parsed.sheetName,
      uploadedAt: new Date().toISOString(),
      headers: parsed.headers,
      rows: parsed.contacts.map((contact, i) => ({
        row: i + 1,
        ...contact,
        status: 'pending',
        lastAttemptAt: null,
        error: null,
      })),
    };
    this.lists.set(list.id, list);
    await this.persist(list);
    return summarize(list);
  }

  summaries(): ListSummary[] {
    return [...this.lists.values()]
      .map(summarize)
      .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
  }

  get(id: string): ContactList {
    const list = this.lists.get(id);
    if (!list) throw new NotFoundException('Contact list not found');
    return list;
  }

  page(id: string, page: number, pageSize: number) {
    const list = this.get(id);
    const totalPages = Math.max(1, Math.ceil(list.rows.length / pageSize));
    const current = Math.min(Math.max(1, page), totalPages);
    const start = (current - 1) * pageSize;
    return {
      list: summarize(list),
      page: current,
      pageSize,
      totalPages,
      rows: list.rows.slice(start, start + pageSize),
    };
  }

  /**
   * Decides, for each row in the range, whether it gets an email. Used both
   * for the preview counts and by the campaign runner, so they always agree.
   */
  planRange(id: string, fromRow: number, toRow: number, skipAlreadySent: boolean): PlannedRow[] {
    const list = this.get(id);
    if (fromRow < 1 || toRow < fromRow) {
      throw new BadRequestException('"From" row must be 1 or more and not after the "To" row.');
    }
    if (toRow > list.rows.length) {
      throw new BadRequestException(`This list only has ${list.rows.length} rows.`);
    }

    const alreadySent = new Set(
      skipAlreadySent ? list.rows.filter((r) => r.status === 'sent').map((r) => r.email) : [],
    );
    const inThisRange = new Set<string>();

    return list.rows.slice(fromRow - 1, toRow).map((contact): PlannedRow => {
      if (!contact.valid) return { contact, action: 'skip', reason: 'Invalid or missing email' };
      if (alreadySent.has(contact.email)) return { contact, action: 'skip', reason: 'Already emailed' };
      if (inThisRange.has(contact.email)) return { contact, action: 'skip', reason: 'Duplicate email in this range' };
      inThisRange.add(contact.email);
      return { contact, action: 'send', reason: null };
    });
  }

  rangeStats(id: string, fromRow: number, toRow: number, skipAlreadySent: boolean) {
    const plan = this.planRange(id, fromRow, toRow, skipAlreadySent);
    const count = (reason: string) => plan.filter((p) => p.reason === reason).length;
    return {
      total: plan.length,
      toSend: plan.filter((p) => p.action === 'send').length,
      invalid: count('Invalid or missing email'),
      alreadySent: count('Already emailed'),
      duplicates: count('Duplicate email in this range'),
    };
  }

  async updateRow(listId: string, row: number, patch: Partial<Pick<ContactRow, 'status' | 'lastAttemptAt' | 'error'>>) {
    const list = this.get(listId);
    const contact = list.rows[row - 1];
    if (!contact) return;
    Object.assign(contact, patch);
    await this.persist(list);
  }

  async remove(id: string): Promise<void> {
    this.get(id);
    this.lists.delete(id);
    await deleteJsonFile(join(LISTS_DIR, `${id}.json`));
  }

  private persist(list: ContactList) {
    return writeJsonFile(join(LISTS_DIR, `${list.id}.json`), list);
  }
}

function summarize({ rows, ...meta }: ContactList): ListSummary {
  return {
    ...meta,
    total: rows.length,
    valid: rows.filter((r) => r.valid).length,
    sent: rows.filter((r) => r.status === 'sent').length,
    failed: rows.filter((r) => r.status === 'failed').length,
  };
}
