import { renderSubject, renderTemplate, textToHtml } from './template.js';

const contact = { businessName: 'Acme Bakery', location: 'Lahore', email: 'hi@acme.com' };

describe('renderTemplate', () => {
  it('fills placeholders, case- and space-insensitive', () => {
    expect(renderTemplate('Hi {{business_name}} in {{ Location }} ({{email}})', contact)).toBe(
      'Hi Acme Bakery in Lahore (hi@acme.com)',
    );
  });

  it('fills any spreadsheet column, including names with digits', () => {
    const withColumns = { ...contact, email: 'hi@acme.com', extraData: { address_line_2: 'Suite 4', email: 'mailto:Hi@Acme.com' } };
    expect(renderTemplate('{{address_line_2}} / {{email}}', withColumns)).toBe('Suite 4 / hi@acme.com');
  });

  it('uses the fallback when the value is empty and leaves unknown tags alone', () => {
    expect(renderTemplate('Hi {{business_name|there}} {{unknown}}', { ...contact, businessName: ' ' })).toBe(
      'Hi there {{unknown}}',
    );
  });
});

describe('renderSubject', () => {
  it('omits empty or whitespace-only subjects', () => {
    expect(renderSubject('', contact)).toBeUndefined();
    expect(renderSubject('  \n ', contact)).toBeUndefined();
  });

  it('renders and trims a provided subject', () => {
    expect(renderSubject('  Hi {{business_name}}  ', contact)).toBe('Hi Acme Bakery');
  });
});

describe('textToHtml', () => {
  it('escapes HTML, keeps line breaks and links URLs', () => {
    expect(textToHtml('<b>Hi</b>\nSee https://brandwings.online')).toContain(
      '&lt;b&gt;Hi&lt;/b&gt;<br>See <a href="https://brandwings.online">https://brandwings.online</a>',
    );
  });
});
