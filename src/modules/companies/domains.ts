/** Addresses anyone can open say nothing about where someone works. Matches the app's list. */
export const PERSONAL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
]);

export const domainOf = (email: string) => email.slice(email.lastIndexOf('@') + 1).toLowerCase();

/** "mail.acme-labs.com" → "Acme Labs". A first guess that support can correct. */
export function companyNameFrom(domain: string): string {
  const parts = domain.split('.');
  // "co.uk" and "com.au" are endings, not names.
  const ending = parts.length > 2 && parts.at(-2)!.length <= 3 ? 2 : 1;
  const label = parts.at(-1 - ending) ?? domain;
  return label
    .split('-')
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(' ');
}
