import { renderTemplate, textToHtml } from './template.js';

const contact = { businessName: 'Acme Bakery', location: 'Lahore', email: 'hi@acme.com' };

describe('renderTemplate', () => {
  it('fills placeholders, case- and space-insensitive', () => {
    expect(renderTemplate('Hi {{business_name}} in {{ Location }} ({{email}})', contact)).toBe(
      'Hi Acme Bakery in Lahore (hi@acme.com)',
    );
  });

  it('uses the fallback when the value is empty and leaves unknown tags alone', () => {
    expect(renderTemplate('Hi {{business_name|there}} {{unknown}}', { ...contact, businessName: ' ' })).toBe(
      'Hi there {{unknown}}',
    );
  });
});

describe('textToHtml', () => {
  it('escapes HTML, keeps line breaks and links URLs', () => {
    expect(textToHtml('<b>Hi</b>\nSee https://brandwings.online')).toContain(
      '&lt;b&gt;Hi&lt;/b&gt;<br>See <a href="https://brandwings.online">https://brandwings.online</a>',
    );
  });
});
