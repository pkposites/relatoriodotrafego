import type { LocalOrder } from './storage';

/** Only the configured Cakto payment origin is allowed for this launch.
 * Never send the private order token to an external payment platform.
 * The public callback reference binds a payment to the server order.
 */
export function safeCheckoutUrl(raw: unknown, orderId: string, accessToken: string | undefined): string | undefined {
  if (typeof raw !== 'string' || !orderId || !accessToken || !raw.startsWith('https://')) return;
  try {
    const url = new URL(raw);
    if (url.origin !== 'https://pay.cakto.com.br' || url.username || url.password || url.hash || url.pathname === '/') return;
    if (url.searchParams.getAll('callback').length !== 1 || url.searchParams.get('callback') !== orderId) return;
    // Check raw, decoded query and path; no order access token may leave the site.
    if (raw.includes(accessToken) || decodeURIComponent(url.pathname + url.search).includes(accessToken)) return;
    // The link contains a callback reference, not payment credentials.
    return url.href;
  } catch {
    return;
  }
}

/** Fail closed if the server reports an unhandled payment issue. */
export function canOpenPayment(status: string, outcome?: 'recusado' | 'reembolsado', message?: string) {
  return status === 'aguardando_pagamento' && outcome !== 'reembolsado' &&
    (!message || (outcome === 'recusado' && message === 'O pagamento não foi aprovado e nada foi cobrado. Você pode tentar de novo.'));
}

/** A waiting QR/payment does not grant another opening. Only a fresh,
 * server-recorded refusal grants one retry, and the callback is unchanged.
 */
export function canStartCheckout(order: Pick<LocalOrder, 'checkoutOpenedAt' | 'checkoutAttemptRevision' | 'purchaseRevocationPending'>, refusals: number) {
  if (order.purchaseRevocationPending || !Number.isSafeInteger(refusals) || refusals < 0) return false;
  return !order.checkoutOpenedAt || refusals > (order.checkoutAttemptRevision ?? 0);
}

export function findRecoverablePaidOrder(orders: LocalOrder[], environment: LocalOrder['environment'], diagnosticId: string, product: LocalOrder['product']) {
  return orders.find((order) =>
    order.environment === environment && order.diagnosticId === diagnosticId && order.product === product &&
    !!order.accessToken && order.access !== 'gratuito'
  );
}
