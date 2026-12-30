import { afterEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';
import { Route, Routes } from 'react-router-dom';
import Order from './Order';
import MyOrders from './MyOrders';
import { Deepening } from '../components/Deepening';
import type { LocalOrder } from '../lib/storage';

vi.mock('../config/env', async () => {
  const actual = await vi.importActual<typeof import('../config/env')>('../config/env');
  return { ...actual, APP_ENV: 'production', IS_DEMO: false, IS_FREE: actual.IS_FREE };
});
const seed = (status: LocalOrder['status'], consent: LocalOrder['purchaseConsent'] = 'granted') => {
 const order: LocalOrder = { id: 'synthetic', accessToken: 'synthetic-local-only', product: 'plano', environment: 'production', access: 'pago', diagnosticId: 'dummy', answers: {}, createdAt: '2026-12-29T00:00:00Z', status, purchaseConsent: consent };
 vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'rdt:orders:v1' ? JSON.stringify([order]) : null });
};
const orderMarkup = () => renderToStaticMarkup(createElement(StaticRouter, {location: '/pedido/synthetic'}, createElement(Routes, null, createElement(Route, {path: '/pedido/:id', element: createElement(Order)}))));
afterEach(() => vi.unstubAllGlobals());
it('paid confirmation puts the PDF CTA before optional measurement and does not expose the token', () => {
 seed('aguardando_informacoes');
 const html = orderMarkup();
 expect(html).toContain('Pagamento confirmado');
 expect(html).toContain('Complete seu plano');
 expect(html).toContain('Gerar meu PDF');
 expect(html).toContain('Adicionar informações (opcional)');
 expect(html.indexOf('Gerar meu PDF')).toBeLessThan(html.indexOf('Autorização opcional de medição'));
 expect(html).toContain('Retirar autorização de medição');
 expect(html).not.toContain('synthetic-local-only');
});
it('denied measurement still permits generation', () => {
 seed('aguardando_informacoes', 'denied');
 const html = orderMarkup();
 expect(html).toContain('Gerar meu PDF');
 expect(html).toContain('Não autorizada');
 expect(html).not.toContain('Retirar autorização de medição');
});
it('busy generation is disabled and optional inputs are not initially shown', () => {
 const html = renderToStaticMarkup(createElement(Deepening, {answers: {}, onSubmit: () => {}, busy: true}));
 expect(html).toContain('disabled');
 expect(html).not.toContain('type="date"');
});
it('generation does not show download without a confirmed link', () => {
 seed('gerando');
 const html = orderMarkup();
 expect(html).toContain('Estamos preparando seu PDF');
 expect(html).toContain('O tempo pode variar');
 expect(html).not.toContain('Baixar meu PDF');
 seed('concluido');
 const done = orderMarkup();
 expect(done).toContain('Verificando o acesso seguro ao PDF');
 expect(done).not.toContain('Baixar meu PDF');
});
it('recovery links to the same order and not a new checkout', () => {
 seed('concluido');
 const html = renderToStaticMarkup(createElement(StaticRouter, {location:'/meus-pedidos'}, createElement(MyOrders)));
 expect(html).toContain('Ver meu PDF');
 expect(html).toContain('/pedido/synthetic');
 expect(html).not.toContain('synthetic-local-only');
});
