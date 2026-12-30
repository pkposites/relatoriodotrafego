import { APP_ENV, IS_DEMO } from '../config/env';
import { api } from './api';
import { getOrder, loadOrders, saveOrder, type LocalOrder } from './storage';

const inflight = new Map<string, Promise<'revoked' | 'denied'>>();
export const PURCHASE_CONSENT_UPDATE = 'rdt-purchase-consent-updated';
const notify = () => { if (typeof window !== 'undefined') window.dispatchEvent(new Event(PURCHASE_CONSENT_UPDATE)); };

/** Revoke with the existing order token in a POST body, never a new URL or
 * third-party request. No endpoint can grant later. The local pending marker
 * is retained on network failure; do not claim the server has revoked yet.
 */
export function revokePurchaseForOrder(order: LocalOrder): Promise<'revoked' | 'denied'> {
  const ongoing = inflight.get(order.id);
  if (ongoing) return ongoing;
  const current = getOrder(order.id) ?? order;
  if (current.purchaseConsent === 'revoked' || current.purchaseConsent === 'denied') return Promise.resolve(current.purchaseConsent);
  if (current.environment !== APP_ENV || IS_DEMO || !current.accessToken) return Promise.reject(new Error('Pedido sem acesso para revogação.'));
  saveOrder({ ...current, purchaseConsent: 'granted', purchaseRevocationPending: true });
  notify();
  const promise = api.revokePurchaseConsent(current.id, current.accessToken).then((r) => {
    const latest = getOrder(current.id);
    if (latest) saveOrder({ ...latest, purchaseConsent: r.purchaseConsent, purchaseRevocationPending: false });
    return r.purchaseConsent;
  }).finally(() => { inflight.delete(order.id); notify(); });
  inflight.set(order.id, promise);
  return promise;
}

export function pendingPurchaseRevocations() {
  return loadOrders().filter((o) => o.environment === APP_ENV && o.purchaseRevocationPending && o.purchaseConsent === 'granted');
}

export async function retryPurchaseRevocations() {
  await Promise.allSettled(pendingPurchaseRevocations().map(revokePurchaseForOrder));
  return pendingPurchaseRevocations().length;
}

/** Changing site advertising preferences to denied/reset also withdraws any
 * separately granted local purchase permissions. Accepting cookies never re-grants.
 */
export async function revokeAllLocalPurchaseConsents() {
  const granted = loadOrders().filter((o) => o.environment === APP_ENV && o.purchaseConsent === 'granted');
  await Promise.allSettled(granted.map(revokePurchaseForOrder));
  return pendingPurchaseRevocations().length;
}
