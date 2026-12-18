import { Readable } from 'node:stream';
import ExcelJS from 'exceljs';

export interface ParsedContact {
  businessName: string;
  location: string;
  /** Normalized (lowercase) email, or the raw cell text when it isn't a valid address. */
  email: string;
  valid: boolean;
  extraData: Record<string, string>;
}

export interface ParsedSheet {
  sheetName: string;
  headers: { businessName: string | null; location: string | null; email: string; columns: string[] };
  contacts: ParsedContact[];
}

export class WorkbookParseError extends Error {}

type Field = 'email' | 'businessName' | 'location';

/** Normalized header names, best match first. */
const HEADER_ALIASES: Record<Field, string[]> = {
  email: ['email', 'emailaddress', 'emails', 'emailid', 'businessemail', 'contactemail', 'mail'],
  businessName: [
    'businessname', 'agencyname', 'business', 'companyname', 'company', 'storename', 'shopname',
    'brandname', 'brand', 'organization', 'organisation', 'name', 'title',
  ],
  location: ['location', 'address', 'fulladdress', 'city', 'area', 'region', 'state', 'country', 'place'],
};

const EMAIL_RE = /[^\s@<>(),;:"'[\]]+@[^\s@<>(),;:"'[\]]+\.[a-z]{2,}/i;
const HEADER_SCAN_ROWS = 10;

export async function parseContactsWorkbook(buffer: Buffer, format: 'xlsx' | 'csv' = 'xlsx'): Promise<ParsedSheet> {
  const workbook = new ExcelJS.Workbook();
  try {
    if (format === 'csv') {
      await workbook.csv.read(Readable.from([buffer]), {
        sheetName: 'CSV',
        // Keep IDs like 00042 and date-like strings exactly as exported.
        map: (value: string) => value,
      });
    } else {
      await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
    }
  } catch {
    throw new WorkbookParseError(format === 'csv'
      ? 'Could not read this CSV. Save it as UTF-8 CSV and quote cells containing commas or line breaks.'
      : 'This file could not be read. Save it as .xlsx (Excel Workbook) and try again.');
  }

  const sheet = workbook.worksheets.find((ws) => ws.actualRowCount > 0);
  if (!sheet) throw new WorkbookParseError('The lead file is empty.');

  const rows = readGrid(sheet);
  const { headerIndex, columns } = detectColumns(rows.map(({ cells }) => cells));
  const header = rows[headerIndex].cells;
  const keys = header.map(templateKey);

  const contacts: ParsedContact[] = [];
  for (const { cells, row } of rows.slice(headerIndex + 1)) {
    const businessName = columns.businessName === null ? '' : (cells[columns.businessName] ?? '');
    const location = columns.location === null ? '' : (cells[columns.location] ?? '');
    const rawEmail = cells[columns.email] ?? '';
    if (!businessName && !location && !rawEmail) continue;

    const match = rawEmail.replace(/mailto:/gi, '').match(EMAIL_RE);
    contacts.push({
      businessName,
      location,
      email: match ? match[0].toLowerCase() : rawEmail,
      valid: Boolean(match),
      extraData: Object.fromEntries(
        keys.map((key, index) => {
          // Use link targets for demo/video columns but keep display names for linked agencies.
          const url = key.endsWith('_link') ? row.findCell(index + 1)?.hyperlink : undefined;
          return [key, url && /^https?:\/\//i.test(url) ? url : (cells[index] ?? '')];
        }),
      ),
    });
  }

  if (contacts.length === 0) throw new WorkbookParseError('No contact rows found under the header row.');

  return {
    sheetName: sheet.name,
    headers: {
      businessName: columns.businessName === null ? null : header[columns.businessName] || null,
      location: columns.location === null ? null : header[columns.location] || null,
      email: header[columns.email] || 'Email',
      columns: header,
    },
    contacts,
  };
}

function templateKey(header: string, index: number): string {
  const normalized = header
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return normalized || `column_${index + 1}`;
}

/** Rows as arrays of trimmed strings, 0-indexed by column, empty rows dropped. */
function readGrid(sheet: ExcelJS.Worksheet) {
  const grid: { cells: string[]; row: ExcelJS.Row }[] = [];
  sheet.eachRow({ includeEmpty: false }, (row) => {
    const cells: string[] = [];
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cells[colNumber - 1] = cellToString(cell.value).replace(/\r\n?/g, '\n').trim();
    });
    if (cells.some(Boolean)) grid.push({ cells: Array.from(cells, (c) => c ?? ''), row });
  });
  return grid;
}

function cellToString(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value !== 'object') return String(value);
  if ('richText' in value) return value.richText.map((part) => part.text).join('');
  if ('hyperlink' in value) {
    return cellToString(value.text as ExcelJS.CellValue) || value.hyperlink;
  }
  if ('result' in value) return cellToString(value.result as ExcelJS.CellValue);
  return '';
}

function detectColumns(grid: string[][]): {
  headerIndex: number;
  columns: Record<Field, number | null> & { email: number };
} {
  for (let r = 0; r < Math.min(grid.length, HEADER_SCAN_ROWS); r++) {
    const email = bestColumn(grid[r], 'email', new Set());
    if (email === null) {
      // Never infer a recipient from a signature in the prewritten email.
      if (grid[r].some((text) => text.toLowerCase().replace(/[^a-z0-9]/g, '') === 'emailbody')) {
        throw new WorkbookParseError('Add an "Email" column for recipient addresses alongside "Email_Body".');
      }
      continue;
    }
    const used = new Set([email]);
    const businessName = bestColumn(grid[r], 'businessName', used);
    if (businessName !== null) used.add(businessName);
    const location = bestColumn(grid[r], 'location', used);
    return { headerIndex: r, columns: { email, businessName, location } };
  }

  // No recognizable "Email" header: treat the first row as headers and pick
  // the column whose values look most like email addresses.
  const counts = new Map<number, number>();
  for (const cells of grid.slice(1)) {
    cells.forEach((cell, col) => {
      if (EMAIL_RE.test(cell)) counts.set(col, (counts.get(col) ?? 0) + 1);
    });
  }
  const email = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (email === undefined) {
    throw new WorkbookParseError('Could not find an email column. Add an "Email" header for recipient addresses.');
  }
  const used = new Set([email]);
  const businessName = bestColumn(grid[0], 'businessName', used);
  if (businessName !== null) used.add(businessName);
  return {
    headerIndex: 0,
    columns: { email, businessName, location: bestColumn(grid[0], 'location', used) },
  };
}

function bestColumn(header: string[], field: Field, exclude: Set<number>): number | null {
  let bestCol: number | null = null;
  let bestScore = 0;

  for (const [col, text] of header.entries()) {
    if (exclude.has(col) || !text) continue;
    const normalized = text.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (field === 'email' && normalized === 'emailbody') continue;
    for (const [rank, alias] of HEADER_ALIASES[field].entries()) {
      // Exact header names beat partial ones ("Business Name" over "Contact Name").
      const score =
        normalized === alias ? 200 - rank
        : alias.length >= 4 && normalized.includes(alias) ? 100 - rank
        : 0;
      if (score > bestScore) {
        bestScore = score;
        bestCol = col;
      }
    }
  }

  return bestCol;
}
