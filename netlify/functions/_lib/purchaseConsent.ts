/** Versioned, optional purchase measurement. Never infer consent from payment or cookie presence.
 * Only cookie values from the first-party request are accepted; format/age validation is
 * not a cryptographic proof of browser provenance.
 */
export const PURCHASE_CONSENT_VERSION = 1 as const;
export type PurchaseConsentState = 'granted' | 'denied' | 'revoked';
export interface PurchaseConsent {
  version: typeof PURCHASE_CONSENT_VERSION;
  state: PurchaseConsentState;
  updatedAt: string;
  fbp?: string;
  fbc?: string;
}
export interface PurchaseChoice {
  version: typeof PURCHASE_CONSENT_VERSION;
  granted: boolean;
  fbp?: string;
  fbc?: string;
}

export function validMetaCookie(kind: 'fbp' | 'fbc', value: unknown, nowMs: number): string | undefined {
  if (typeof value !== 'string' || value.length > 200) return;
  const pattern = kind === 'fbp' ? /^fb\.\d{1,2}\.(\d{13})\.\d{1,30}$/ : /^fb\.\d{1,2}\.(\d{13})\.[A-Za-z0-9_-]{1,150}$/;
  const match = pattern.exec(value);
  if (!match) return;
  const timestamp = Number(match[1]);
  if (timestamp < nowMs - 90 * 86400_000 || timestamp > nowMs + 5 * 60_000) return;
  return value;
}

function firstPartyCookie(header: string, name: string, nowMs: number, kind: 'fbp' | 'fbc') {
  const matched = header.split(';').map((s) => s.trim()).filter((s) => s.startsWith(name + '='));
  if (matched.length !== 1) return;
  try { return validMetaCookie(kind, decodeURIComponent(matched[0].slice(name.length + 1)), nowMs); }
  catch { return; }
}

/** Only this endpoint extracts matching cookies from the first-party HTTP request.
 * The browser must expressly opt in and already allow site cookies to include them.
 * The buyer's e-mail, phone and external checkout cookies are never used.
 */
export function parsePurchaseChoice(raw: unknown, cookieHeader: string, nowMs: number): PurchaseChoice | undefined {
  if (!raw || typeof raw !== 'object') return;
  const v = raw as Record<string, unknown>;
  if (v.version !== PURCHASE_CONSENT_VERSION || typeof v.granted !== 'boolean') return;
  const result: PurchaseChoice = { version: PURCHASE_CONSENT_VERSION, granted: v.granted };
  if (v.granted && v.useSiteCookies === true) {
    const fbp = firstPartyCookie(cookieHeader, '_fbp', nowMs, 'fbp');
    const fbc = firstPartyCookie(cookieHeader, '_fbc', nowMs, 'fbc');
    if (fbp) result.fbp = fbp;
    if (fbc) result.fbc = fbc;
  }
  return result;
}

export function recordPurchaseChoice(input: PurchaseChoice | undefined, date: Date): PurchaseConsent | undefined {
  if (!input || input.version !== PURCHASE_CONSENT_VERSION || typeof input.granted !== 'boolean') return;
  const consent: PurchaseConsent = { version: PURCHASE_CONSENT_VERSION, state: input.granted ? 'granted' : 'denied', updatedAt: date.toISOString() };
  if (input.granted) {
    const fbp = validMetaCookie('fbp', input.fbp, date.getTime());
    const fbc = validMetaCookie('fbc', input.fbc, date.getTime());
    if (fbp) consent.fbp = fbp;
    if (fbc) consent.fbc = fbc;
  }
  return consent;
}
