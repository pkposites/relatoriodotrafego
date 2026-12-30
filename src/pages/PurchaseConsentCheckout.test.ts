import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';
import Checkout from './Checkout';
import Privacy from './Privacy';
vi.mock('../config/env', async () => {
  const actual = await vi.importActual<typeof import('../config/env')>('../config/env');
  return { ...actual, APP_ENV: 'production', IS_DEMO: false, IS_FREE: false, PAYWALL_ON: true, PURCHASE_CONSENT_ON: true };
});
beforeEach(() => {
  const data = new Map<string, string>();
  data.set('rdt:quiz:v3', JSON.stringify({ sessionId: 'dx_test', screen: 11, startedAt: '2026-12-29T00:00:00Z', completedAt: '2026-12-29T00:00:00Z', answers: {} }));
  vi.stubGlobal('localStorage', { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => data.set(k, v) });
});
afterEach(() => vi.unstubAllGlobals());
it('renders explicit purchase consent unchecked and optional, with the same paid checkout CTA', () => {
  const html = renderToStaticMarkup(createElement(StaticRouter, { location: '/checkout?produto=plano' }, createElement(Checkout)));
  expect(html).toContain('Publicidade (opcional)');
  expect(html).toContain('Autorizo a QVN Ads');
  expect(html).toContain('Não marcar esta opção não altera o preço');
  expect(html).toContain('Ir para o pagamento');
  expect(html).toContain('R$ 68,89');
  const checkbox = html.match(/<input type="checkbox"[^>]*>/)?.[0];
  expect(checkbox).toBeTruthy();
  expect(checkbox).not.toContain('checked');
  expect(checkbox).not.toContain('required');
});
it('candidate-only privacy describes one optional Netlify emitter and no separate Cakto Purchase', () => {
  const html = renderToStaticMarkup(createElement(StaticRouter, { location: '/privacidade' }, createElement(Privacy)));
  expect(html).toContain('integração própria de Purchase da Cakto fica desligada');
  expect(html).toContain('pela API de Conversões do próprio servidor');
  expect(html).toContain('sem novo evento da Cakto');
  expect(html).not.toContain('a Cakto envia o evento Purchase pelo navegador e servidor');
  expect(html).toContain('não será reaberto pelo site enquanto essa retirada estiver pendente');
});
