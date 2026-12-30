import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canOpenPayment, canStartCheckout, findRecoverablePaidOrder, safeCheckoutUrl } from './checkoutRecovery';
import { getOrder, loadOrders, saveOrder, type LocalOrder } from './storage';

const accessToken = 'example_private_token_not_a_credential';
const order: LocalOrder = {
  id: 'rdt_order_1234', accessToken, access: 'pago', product: 'plano',
  environment: 'production', diagnosticId: 'dx_1234', answers: {},
  status: 'aguardando_pagamento', createdAt: '2026-12-29T00:00:00Z',
};
const checkout = 'https://pay.cakto.com.br/offer?callback=' + order.id;
const sdk = () => new Map<string, string>();
beforeEach(() => {
  const map = sdk();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key)
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('recovery of paid checkout', () => {
  it('accepts only the HTTPS Cakto payment URL with a callback to this order', () => {
    expect(safeCheckoutUrl(checkout, order.id, accessToken)).toBe(checkout);
    for (const bad of [
      checkout.replace('https:', 'http:'),
      checkout.replace('pay.cakto.com.br', 'pay.cakto.com.br.evil.test'),
      checkout.replace('pay.cakto.com.br', 'evil.test@pay.cakto.com.br'),
      checkout.replace(order.id, 'rdt_other'),
      checkout + '&callback=rdt_other',
      checkout + '#' + accessToken,
      checkout + '&token=' + accessToken,
      checkout + '&x=' + accessToken.replace('_', '%5F'),
      'javascript:alert(1)',
    ]) expect(safeCheckoutUrl(bad, order.id, accessToken)).toBeUndefined();
    expect(safeCheckoutUrl(checkout, order.id, undefined)).toBeUndefined();
  });

  it('opens payment only for an unproblematic server-verified waiting state', () => {
    expect(canOpenPayment('aguardando_pagamento')).toBe(true);
    expect(canOpenPayment('aguardando_pagamento', 'recusado', 'O pagamento não foi aprovado e nada foi cobrado. Você pode tentar de novo.')).toBe(true);
    expect(canOpenPayment('aguardando_pagamento', 'recusado', 'Pagamento recebido com valor diferente do esperado. O suporte vai verificar.')).toBe(false);
    for (const status of ['aguardando_informacoes', 'concluido', 'gerando', 'falha']) expect(canOpenPayment(status)).toBe(false);
    expect(canOpenPayment('aguardando_pagamento', 'reembolsado')).toBe(false);
    expect(canOpenPayment('aguardando_pagamento', undefined, 'Pagamento recebido com valor diferente do esperado. O suporte vai verificar.')).toBe(false);
  });

  it('allows one initial opening and no new charge link until a fresh refusal', () => {
    expect(canStartCheckout(order, -1)).toBe(false);
    expect(canStartCheckout(order, 0)).toBe(true);
    expect(canStartCheckout({ ...order, purchaseRevocationPending: true }, 0)).toBe(false);
    expect(canStartCheckout({ ...order, purchaseRevocationPending: false }, 0)).toBe(true);
    const opened = { ...order, checkoutOpenedAt: '2026-12-29T00:01:00Z', checkoutAttemptRevision: 0 };
    expect(canStartCheckout(opened, 0)).toBe(false); // QR or boleto pending; no fresh refusal.
    expect(canStartCheckout(opened, 1)).toBe(true); // new server-confirmed refusal.
    const retry = { ...opened, checkoutAttemptRevision: 1 };
    expect(canStartCheckout(retry, 1)).toBe(false);
    expect(canStartCheckout(retry, 2)).toBe(true);
    expect(saveOrder({ ...opened, checkoutUrl: checkout })).toBe(true);
    expect(saveOrder({ ...retry, checkoutUrl: checkout })).toBe(true);
    expect(saveOrder({ ...order, checkoutUrl: checkout })).toBe(true); // stale poll in another tab.
    expect(getOrder(order.id)?.checkoutAttemptRevision).toBe(1);
  });

  it('keeps the same order reference and URL after browser recovery and retry', () => {
    expect(saveOrder({ ...order, checkoutUrl: checkout })).toBe(true);
    const sameOrder = findRecoverablePaidOrder(loadOrders(), 'production', order.diagnosticId, order.product);
    expect(sameOrder?.id).toBe(order.id);
    expect(sameOrder?.checkoutUrl).toBe(checkout);
    expect(saveOrder({ ...order, checkoutUrl: checkout, checkoutOpenedAt: '2026-12-29T00:01:00Z' })).toBe(true);
    expect(loadOrders()).toHaveLength(1);
    expect(getOrder(order.id)?.checkoutUrl).toBe(checkout);
    expect(findRecoverablePaidOrder(loadOrders(), 'test', order.diagnosticId, order.product)).toBeUndefined();
    expect(findRecoverablePaidOrder([{ ...order, access: 'gratuito' }], 'production', order.diagnosticId, order.product)).toBeUndefined();
  });

  it('retains paid access when other orders reach the usual storage cap', () => {
    expect(saveOrder({ ...order, checkoutUrl: checkout })).toBe(true);
    for (let i = 1; i <= 25; i++) saveOrder({ ...order, id: 'demo_' + i, environment: 'demo', accessToken: undefined });
    expect(getOrder(order.id)?.checkoutUrl).toBe(checkout);
    expect(loadOrders()).toHaveLength(21);
  });

  it('does not report saved access if local storage cannot persist', () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new Error('storage unavailable'); } });
    expect(saveOrder({ ...order, checkoutUrl: checkout })).toBe(false);
  });
});
