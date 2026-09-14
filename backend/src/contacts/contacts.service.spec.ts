import { ContactsService, type ContactList, type ContactRow } from './contacts.service.js';

function row(n: number, email: string, extra: Partial<ContactRow> = {}): ContactRow {
  return {
    row: n,
    businessName: `Biz ${n}`,
    location: '',
    email,
    valid: email.includes('@'),
    status: 'pending',
    lastAttemptAt: null,
    error: null,
    ...extra,
  };
}

function serviceWith(rows: ContactRow[]) {
  const service = new ContactsService();
  const list: ContactList = {
    id: 'list',
    fileName: 'leads.xlsx',
    sheetName: 'Sheet1',
    uploadedAt: new Date().toISOString(),
    headers: { businessName: 'Name', location: null, email: 'Email' },
    rows,
  };
  (service as unknown as { lists: Map<string, ContactList> }).lists.set(list.id, list);
  return service;
}

describe('ContactsService.planRange', () => {
  const service = serviceWith([
    row(1, 'a@x.com', { status: 'sent' }),
    row(2, 'b@x.com'),
    row(3, 'bad'),
    row(4, 'b@x.com'),
    row(5, 'a@x.com'),
    row(6, 'c@x.com'),
  ]);

  it('skips invalid, already-emailed and duplicate rows within the range', () => {
    const plan = service.planRange('list', 2, 6, true);
    expect(plan.map((p) => [p.contact.row, p.action, p.reason])).toEqual([
      [2, 'send', null],
      [3, 'skip', 'Invalid or missing email'],
      [4, 'skip', 'Duplicate email in this range'],
      [5, 'skip', 'Already emailed'],
      [6, 'send', null],
    ]);
    expect(service.rangeStats('list', 2, 6, true)).toEqual({
      total: 5,
      toSend: 2,
      invalid: 1,
      alreadySent: 1,
      duplicates: 1,
    });
  });

  it('resends already-emailed rows when asked to', () => {
    const plan = service.planRange('list', 1, 1, false);
    expect(plan[0].action).toBe('send');
  });

  it('rejects ranges outside the list', () => {
    expect(() => service.planRange('list', 5, 7, true)).toThrow('only has 6 rows');
    expect(() => service.planRange('list', 4, 2, true)).toThrow();
  });
});
