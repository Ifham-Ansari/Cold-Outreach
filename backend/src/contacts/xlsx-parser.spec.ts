import ExcelJS from 'exceljs';
import { parseContactsWorkbook, WorkbookParseError } from './xlsx-parser.js';

async function workbook(rows: unknown[][]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet('Leads').addRows(rows);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe('parseContactsWorkbook', () => {
  it('maps business name, location and email columns by header', async () => {
    const buffer = await workbook([
      ['Location', 'Phone', 'Email Address', 'Business Name'],
      ['Lahore', '123', 'Info@Acme.com', 'Acme'],
      ['Karachi', '456', 'not-an-email', 'Beta'],
      [null, null, null, null],
      ['Dubai', '789', 'mailto:hello@gamma.ae', 'Gamma'],
    ]);

    const parsed = await parseContactsWorkbook(buffer);

    expect(parsed.headers).toEqual({ businessName: 'Business Name', location: 'Location', email: 'Email Address' });
    expect(parsed.contacts).toEqual([
      { businessName: 'Acme', location: 'Lahore', email: 'info@acme.com', valid: true },
      { businessName: 'Beta', location: 'Karachi', email: 'not-an-email', valid: false },
      { businessName: 'Gamma', location: 'Dubai', email: 'hello@gamma.ae', valid: true },
    ]);
  });

  it('finds a header row below a title and reads hyperlink cells', async () => {
    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet('Sheet1');
    sheet.addRow(['Scraped leads — September']);
    sheet.addRow(['Company', 'City', 'E-mail']);
    sheet.addRow(['Delta', 'Islamabad', { text: 'sales@delta.pk', hyperlink: 'mailto:sales@delta.pk' }]);
    const parsed = await parseContactsWorkbook(Buffer.from(await wb.xlsx.writeBuffer()));

    expect(parsed.contacts).toEqual([
      { businessName: 'Delta', location: 'Islamabad', email: 'sales@delta.pk', valid: true },
    ]);
  });

  it('falls back to the column that contains email addresses', async () => {
    const buffer = await workbook([
      ['Name', 'Contact'],
      ['Acme', 'a@acme.com'],
      ['Beta', 'b@beta.com'],
    ]);
    const parsed = await parseContactsWorkbook(buffer);
    expect(parsed.contacts.map((c) => [c.businessName, c.email])).toEqual([
      ['Acme', 'a@acme.com'],
      ['Beta', 'b@beta.com'],
    ]);
  });

  it('rejects files that are not xlsx', async () => {
    await expect(parseContactsWorkbook(Buffer.from('hello'))).rejects.toBeInstanceOf(WorkbookParseError);
  });
});
