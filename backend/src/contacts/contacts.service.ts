import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Filter, UpdateFilter } from 'mongodb';
import { randomUUID } from 'node:crypto';
import { collection, type Doc, withoutMongoId } from '../common/database.js';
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
export class ContactsService {
  private get lists() {
    return collection<ContactList>('lists');
  }

  async importWorkbook(fileName: string, buffer: Buffer): Promise<ListSummary> {
    const parsed = await parseContactsWorkbook(buffer);
    const id = randomUUID();
    const list: Doc<ContactList> = {
      _id: id,
      id,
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
    await this.lists.insertOne(list);
    return summarize(list);
  }

  async summaries(): Promise<ListSummary[]> {
    // Summaries only need each row's validity and status, not the contact details.
    const lists = await this.lists
      .find({}, { projection: { 'rows.valid': 1, 'rows.status': 1, id: 1, fileName: 1, sheetName: 1, uploadedAt: 1, headers: 1 } })
      .sort({ uploadedAt: -1 })
      .toArray();
    return lists.map(summarize);
  }

  async get(id: string): Promise<ContactList> {
    const list = await this.lists.findOne({ _id: id });
    if (!list) throw new NotFoundException('Contact list not found');
    return withoutMongoId(list);
  }

  async page(id: string, page: number, pageSize: number) {
    const list = await this.get(id);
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

  async rangeStats(id: string, fromRow: number, toRow: number, skipAlreadySent: boolean) {
    const plan = planRange(await this.get(id), fromRow, toRow, skipAlreadySent);
    const count = (reason: string) => plan.filter((p) => p.reason === reason).length;
    return {
      total: plan.length,
      toSend: plan.filter((p) => p.action === 'send').length,
      invalid: count('Invalid or missing email'),
      alreadySent: count('Already emailed'),
      duplicates: count('Duplicate email in this range'),
    };
  }

  /** Updates one row in place, so concurrent campaigns on the same list never overwrite each other. */
  async updateRow(listId: string, row: number, patch: Partial<Pick<ContactRow, 'status' | 'lastAttemptAt' | 'error'>>) {
    const path = `rows.${row - 1}`;
    const set = Object.fromEntries(Object.entries(patch).map(([key, value]) => [`${path}.${key}`, value]));
    await this.lists.updateOne(
      { _id: listId, [`${path}.row`]: row } as Filter<Doc<ContactList>>,
      { $set: set } as UpdateFilter<Doc<ContactList>>,
    );
  }

  async remove(id: string): Promise<void> {
    const { deletedCount } = await this.lists.deleteOne({ _id: id });
    if (!deletedCount) throw new NotFoundException('Contact list not found');
  }
}

/**
 * Decides, for each row in the range, whether it gets an email. Used both
 * for the preview counts and when a campaign starts, so they always agree.
 */
export function planRange(list: ContactList, fromRow: number, toRow: number, skipAlreadySent: boolean): PlannedRow[] {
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

function summarize({ rows, ...meta }: ContactList | Doc<ContactList>): ListSummary {
  const { _id: _omit, ...rest } = meta as Doc<Omit<ContactList, 'rows'>>;
  return {
    ...rest,
    total: rows.length,
    valid: rows.filter((r) => r.valid).length,
    sent: rows.filter((r) => r.status === 'sent').length,
    failed: rows.filter((r) => r.status === 'failed').length,
  };
}
