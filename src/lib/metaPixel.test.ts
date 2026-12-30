/** Critério de aceite: depois de revogar o consentimento, nada vai ao pixel nem à API de Conversões. */
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('consentimento do pixel', () => {
  it('revogado depois de aceitar: pixelEvent não chama fbq nem o gateway', async () => {
    vi.stubEnv('VITE_META_PIXEL_ID', '123');
    vi.stubEnv('VITE_CAPI', 'on');
    const store = new Map<string, string>();
    const sent: string[] = [];
    const fbqCalls: unknown[][] = [];
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
    const fbq = Object.assign((...args: unknown[]) => void fbqCalls.push(args), { queue: [], loaded: true, version: '2.0', push: null });
    vi.stubGlobal('window', { fbq });
    vi.stubGlobal('document', { cookie: '', head: { appendChild: () => undefined }, createElement: () => ({}) });
    vi.stubGlobal('location', { origin: 'https://diagnostico.relatoriorda.com.br', pathname: '/resultado' });
    vi.stubGlobal('fetch', async (url: string) => {
      sent.push(url);
      return new Response('{}');
    });
    const px = await import('./metaPixel');
    px.setConsent('granted'); // carrega e manda PageView
    const depoisDoAceite = sent.length;
    expect(depoisDoAceite).toBe(1);
    px.pixelEvent('Lead');
    expect(sent.length).toBe(2);
    px.setConsent('denied');
    const fbqAntes = fbqCalls.filter((c) => c[0] === 'track' || c[0] === 'trackCustom').length;
    px.pixelEvent('Lead');
    px.pixelEvent('ViewContent');
    expect(sent.length).toBe(2);
    expect(fbqCalls.filter((c) => c[0] === 'track' || c[0] === 'trackCustom').length).toBe(fbqAntes);
    expect(fbqCalls.some((c) => c[0] === 'consent' && c[1] === 'revoke')).toBe(true);
  });
});
