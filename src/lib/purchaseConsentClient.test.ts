import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { getOrder, saveOrder, type LocalOrder } from './storage';
import { revokePurchaseForOrder, pendingPurchaseRevocations, retryPurchaseRevocations, revokeAllLocalPurchaseConsents } from './purchaseConsentClient';
import { api } from './api';

vi.mock('../config/env', async () => {
  const actual = await vi.importActual<typeof import('../config/env')>('../config/env');
  return { ...actual, APP_ENV: 'production', IS_DEMO: false };
});

const order: LocalOrder = { id: 'rdt_testConsent', accessToken: 'fictitious-private-token', access: 'pago', product: 'plano', environment: 'production', diagnosticId: 'dx-test', answers: {}, status: 'aguardando_pagamento', createdAt: '2026-12-29T00:00:00Z', purchaseConsent: 'granted' };

beforeEach(() => {
  const local = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => local.get(k) ?? null, setItem: (k: string, v: string) => local.set(k, v), removeItem: (k: string) => local.delete(k) });
  saveOrder(order);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('withdrawal in the same browser', () => {
  it('keeps failed withdrawal pending through a stale poll, retries and never restores an old grant', async () => {
    const revoke = vi.spyOn(api, 'revokePurchaseConsent').mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ purchaseConsent: 'revoked' });
    await expect(revokePurchaseForOrder(order)).rejects.toThrow('offline');
    expect(pendingPurchaseRevocations()).toHaveLength(1);
    saveOrder(order); // stale status response / different tab
    expect(pendingPurchaseRevocations()).toHaveLength(1);
    expect(await retryPurchaseRevocations()).toBe(0);
    expect(revoke).toHaveBeenLastCalledWith(order.id, order.accessToken);
    saveOrder(order);
    expect(getOrder(order.id)?.purchaseConsent).toBe('revoked');
    expect(pendingPurchaseRevocations()).toHaveLength(0);
  });

  it('cookie preference withdrawal revokes granted orders only; never creates grants', async () => {
    saveOrder({ ...order, id: 'rdt_denied', purchaseConsent: 'denied' });
    saveOrder({ ...order, id: 'rdt_old', purchaseConsent: undefined });
    const revoke = vi.spyOn(api, 'revokePurchaseConsent').mockResolvedValue({ purchaseConsent: 'revoked' });
    expect(await revokeAllLocalPurchaseConsents()).toBe(0);
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(getOrder(order.id)?.purchaseConsent).toBe('revoked');
    expect(getOrder('rdt_denied')?.purchaseConsent).toBe('denied');
    expect(getOrder('rdt_old')?.purchaseConsent).toBeUndefined();
  });
});
