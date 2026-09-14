import { join, resolve } from 'node:path';

/** Everything the app stores (accounts, uploaded lists, attachments, campaign history). */
export const DATA_DIR = process.env.DATA_DIR
  ? resolve(process.env.DATA_DIR)
  : join(process.cwd(), 'data');

export const LISTS_DIR = join(DATA_DIR, 'lists');
export const UPLOADS_DIR = join(DATA_DIR, 'uploads');
