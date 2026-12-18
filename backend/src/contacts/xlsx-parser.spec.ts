import ExcelJS from 'exceljs';
import { renderTemplate } from '../campaigns/template.js';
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

    expect(parsed.headers).toEqual({
      businessName: 'Business Name', location: 'Location', email: 'Email Address',
      columns: ['Location', 'Phone', 'Email Address', 'Business Name'],
    });
    expect(parsed.contacts).toEqual([
      { businessName: 'Acme', location: 'Lahore', email: 'info@acme.com', valid: true, extraData: { location: 'Lahore', phone: '123', email_address: 'Info@Acme.com', business_name: 'Acme' } },
      { businessName: 'Beta', location: 'Karachi', email: 'not-an-email', valid: false, extraData: { location: 'Karachi', phone: '456', email_address: 'not-an-email', business_name: 'Beta' } },
      { businessName: 'Gamma', location: 'Dubai', email: 'hello@gamma.ae', valid: true, extraData: { location: 'Dubai', phone: '789', email_address: 'mailto:hello@gamma.ae', business_name: 'Gamma' } },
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
      { businessName: 'Delta', location: 'Islamabad', email: 'sales@delta.pk', valid: true, extraData: { company: 'Delta', city: 'Islamabad', e_mail: 'sales@delta.pk' } },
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

  const headers = [
    'Lead_ID', 'Priority_Tier', 'Agency_Name', 'Country', 'City', 'Email',
    'Contact_Person_Name', 'First_Name_Used', 'Personalized_Hook', 'Subject', 'Email_Body',
    'Video_Link', 'Live_Demo_Link', 'Outreach_Status', 'Research_Notes',
  ];
  const values = [
    '00042', 'A', 'Atlas, Inc.', 'Pakistan', 'Karachi', 'SARA@atlas.test',
    'Sara Khan', 'Sara', 'Your "new" site', 'Hello, Sara', 'Hi Sara,\n\nA  short note.',
    'https://example.com/video', 'https://example.com/demo', 'New', 'Research, notes',
  ];

  it.each(['xlsx', 'csv'] as const)('renders all agency fields from %s', async (format) => {
    const buffer = format === 'xlsx'
      ? await workbook([headers, values])
      : Buffer.from('\uFEFF' + headers.join(',') + '\r\n' +
          '"00042","A","Atlas, Inc.","Pakistan","Karachi","SARA@atlas.test","Sara Khan","Sara","Your ""new"" site","Hello, Sara","Hi Sara,\r\n\r\nA  short note.","https://example.com/video","https://example.com/demo","New","Research, notes"\r\n');
    const parsed = await parseContactsWorkbook(buffer, format);
    expect(parsed.headers.columns).toEqual(headers);
    expect(parsed.contacts).toHaveLength(1);
    const [lead] = parsed.contacts;
    expect(lead).toMatchObject({ businessName: 'Atlas, Inc.', location: 'Karachi', valid: true });
    headers.forEach((header, i) => {
      expect(renderTemplate(`{{${header}}}`, lead)).toBe(header === 'Email' ? 'sara@atlas.test' : values[i]);
    });
  });

  it('uses XLSX link targets for video and demo links and keeps agency labels', async () => {
    const link = (text: string) => ({ text, hyperlink: 'https://example.com/' + text });
    const buffer = await workbook([
      ['Contact_Person_Name', 'Agency_Name', 'Email', 'Video_Link', 'Live_Demo_Link'],
      ['Sara', link('Atlas'), 'sara@atlas.test', link('video'), link('demo')],
    ]);
    const [lead] = (await parseContactsWorkbook(buffer)).contacts;
    expect(renderTemplate('{{business_name}} {{video_link}} {{live_demo_link}}', lead))
      .toBe('Atlas https://example.com/video https://example.com/demo');
  });

  it.each(['', 'Email,City\n"unclosed', 'Agency_Name,Email_Body\nAtlas,From me@example.com'])(
    'rejects invalid CSV input %j',
    async (csv) => {
      await expect(parseContactsWorkbook(Buffer.from(csv), 'csv')).rejects.toBeInstanceOf(WorkbookParseError);
    },
  );

  it('rejects files that are not xlsx', async () => {
    await expect(parseContactsWorkbook(Buffer.from('hello'))).rejects.toBeInstanceOf(WorkbookParseError);
  });
});
