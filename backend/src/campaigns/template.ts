export interface TemplateContact {
  businessName: string;
  location: string;
  email: string;
  extraData?: Record<string, string>;
}

/** {{business_name}}, {{location}}, {{email}} — with an optional fallback: {{business_name|there}} */
const PLACEHOLDER_RE = /\{\{\s*([a-z0-9_]+)\s*(?:\|([^}]*))?\}\}/gi;

export function renderTemplate(template: string, contact: TemplateContact): string {
  const values: Record<string, string> = {
    // Any other column of the row, e.g. {{phone}} or {{address_line_2}}.
    ...contact.extraData,
    business_name: contact.businessName,
    location: contact.location,
    // The cleaned-up address, not the raw cell of a column that happens to be called "Email".
    email: contact.email,
  };
  return template.replace(PLACEHOLDER_RE, (match, key: string, fallback?: string) => {
    const value = values[key.toLowerCase()];
    if (value === undefined) return match;
    return value.trim() || (fallback ?? '').trim();
  });
}

export function renderSubject(subject: string, contact: TemplateContact): string | undefined {
  const rendered = renderTemplate(subject, contact).replace(/\s*\r?\n\s*/g, ' ').trim();
  return rendered || undefined;
}

export function textToHtml(text: string): string {
  const escaped = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
  const linked = escaped.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#222">${linked.replace(/\r?\n/g, '<br>')}</div>`;
}
