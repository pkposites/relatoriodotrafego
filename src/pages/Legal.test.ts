import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';
import Privacy from './Privacy';
import Checkout from './Checkout';
import MyOrders from './MyOrders';

vi.mock('../config/env', async () => {
  const actual = await vi.importActual<typeof import('../config/env')>('../config/env');
  return { ...actual, APP_ENV: 'production', IS_DEMO: false, IS_FREE: true, PAYWALL_ON: false, PURCHASE_CONSENT_ON: false };
});
vi.mock('../lib/metaPixel', async () => {
  const actual = await vi.importActual<typeof import('../lib/metaPixel')>('../lib/metaPixel');
  return { ...actual, PIXEL_ID: 'public-test-pixel' };
});

beforeEach(() => {
  const storage = new Map<string, string>();
  storage.set('rdt:quiz:v3', JSON.stringify({ sessionId: 'dx_test', screen: 11, startedAt: '2026-12-29T00:00:00Z', completedAt: '2026-12-29T00:00:00Z', answers: {} }));
  storage.set('rdt:orders:v1', JSON.stringify([{ id: 'rdt_test', accessToken: 'test-private-order-access', environment: 'production', product: 'plano', access: 'gratuito', diagnosticId: 'dx_test', createdAt: '2026-12-29T00:00:00Z', answers: {}, status: 'aguardando_informacoes' }]));
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) });
});
afterEach(() => vi.unstubAllGlobals());

const render = (url: string, element: React.ReactNode) => renderToStaticMarkup(createElement(StaticRouter, { location: url }, element));

describe('public legal/support information', () => {
  it('renders complete terms with official supplier, price, seven-day return and official refund contacts', () => {
    const html = render('/termos', createElement(Privacy));
    for (const expected of ['31.535.502/0001-40', 'Rua Pera Natal', 'R$ 67,90', 'R$ 0,99', 'R$ 68,89', 'até sete dias', 'https://reembolso.cakto.com.br', 'https://wa.me/5511991912707', 'até cinco dias', 'gratuito']) expect(html).toContain(expected);
    expect(html).not.toContain('[CONTATO CONFIRMADO]');
    expect(html).not.toContain('Rascunho operacional');
  });
  it('discloses the separation of site consent and checkout purchase tracking without promising propagation', () => {
    const html = render('/privacidade', createElement(Privacy));
    for (const expected of ['Só com a sua autorização neste site', 'não garante a propagação', 'e-mail e telefone do comprador', 'O site não emite outro Purchase', 'https://www.cakto.com.br/politica-de-privacidade', 'https://wa.me/5511991912707', 'Não há recuperação automática']) expect(html.toLowerCase()).toContain(expected.toLowerCase());
  });
  it('renders the free checkout with visible terms/privacidade and support before creating the order', () => {
    const html = render('/checkout?produto=plano', createElement(Checkout));
    expect(html).toContain('Gerar meu plano grátis');
    expect(html).toContain('href="/termos"');
    expect(html).toContain('href="/privacidade"');
    expect(html).toContain('https://wa.me/5511991912707');
    expect(html).not.toContain('pay.cakto.com.br');
  });
  it('renders only the public order reference in MyOrders and never its access token', () => {
    const html = render('/meus-pedidos', createElement(MyOrders));
    expect(html).toContain('/pedido/rdt_test');
    expect(html).toContain('https://wa.me/5511991912707');
    expect(html).not.toContain('test-private-order-access');
  });
});
