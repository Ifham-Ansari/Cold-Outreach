import { planRange, type ContactList, type ContactRow } from './contacts.service.js';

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

function listWith(rows: ContactRow[]): ContactList {
  return {
    id: 'list',
    fileName: 'leads.xlsx',
    sheetName: 'Sheet1',
    uploadedAt: new Date().toISOString(),
    headers: { businessName: 'Name', location: null, email: 'Email' },
    rows,
  };
}

describe('planRange', () => {
  const list = listWith([
    row(1, 'a@x.com', { status: 'sent' }),
    row(2, 'b@x.com'),
    row(3, 'bad'),
    row(4, 'b@x.com'),
    row(5, 'a@x.com'),
    row(6, 'c@x.com'),
  ]);

  it('skips invalid, already-emailed and duplicate rows within the range', () => {
    const plan = planRange(list, 2, 6, true);
    expect(plan.map((p) => [p.contact.row, p.action, p.reason])).toEqual([
      [2, 'send', null],
      [3, 'skip', 'Invalid or missing email'],
      [4, 'skip', 'Duplicate email in this range'],
      [5, 'skip', 'Already emailed'],
      [6, 'send', null],
    ]);
  });

  it('resends already-emailed rows when asked to', () => {
    const plan = planRange(list, 1, 1, false);
    expect(plan[0].action).toBe('send');
  });

  it('rejects ranges outside the list', () => {
    expect(() => planRange(list, 5, 7, true)).toThrow('only has 6 rows');
    expect(() => planRange(list, 4, 2, true)).toThrow();
  });
});
