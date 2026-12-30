/**
 * Ensaio sem dinheiro real: aviso da Cakto → função da Netlify → pedido, fila e (se ligado) Purchase.
 * Tudo em memória, com pedidos e ids fictícios.
 */
import { describe, expect, it, vi } from 'vitest';
import { PROFILES } from '../../../src/domain/profiles';
import { browserPayload, parseBrowserEvent, purchaseEventId, purchasePayload } from './capi';
import { caktoSignature, translateCakto, verifyCakto } from './cakto';
import { inboxPrefix, reconcileCakto, receiveCakto, type InboxEntry } from './caktoInbox';
import { loadConfig } from './config';
import { createOrder, getOrder, revokeOrderPurchaseConsent, statusView, type Deps } from './orders';
import { parsePurchaseChoice, type PurchaseChoice } from './purchaseConsent';
import { MemoryKV } from './store';

const SECRET = 'segredo-cakto-ficticio';
const ENV = {
  APP_MODE: 'test', PUBLIC_BASE_URL: 'https://diagnostico.relatoriorda.com.br', OPENAI_API_KEY: 'sk-teste', OPENAI_MODEL: 'modelo-teste',
  DOWNLOAD_SIGNING_SECRET: 'segredo-download', INTERNAL_TASK_SECRET: 'segredo-interno',
  PAYWALL: 'on', PAYMENT_PROVIDER: 'cakto', CAKTO_WEBHOOK_SECRET: SECRET, CHECKOUT_URL_PLANO: 'https://pay.cakto.com.br/4jcq93j_1257574', CAKTO_ALLOWED_OFFERS: '4jcq93j', CAKTO_PRODUCT_ID: 'ca53ff15-b423-4eb9-b685-cd2bfb027e36',
  META_PIXEL_ID: '2018578222100683',
};
const answers = PROFILES.local_whatsapp.answers;
const NOW = Date.parse('2026-12-29T22:00:00Z');
const COOKIE_FBP = 'fb.1.' + String(NOW - 60000) + '.123456';
const COOKIE_FBC = 'fb.1.' + String(NOW - 60000) + '.TestClick123';
const GRANT: PurchaseChoice = { version: 1, granted: true, fbp: COOKIE_FBP, fbc: COOKIE_FBC };

class FlakyKV extends MemoryKV {
  failOrderReads = 0;
  failInboxWrites = false;
  beforeDispatch?: () => Promise<void>;
  async getJSON<T>(key: string) {
    if (this.failOrderReads > 0 && key.includes('/orders/')) {
      this.failOrderReads--;
      throw new Error('armazenamento fora do ar');
    }
    return super.getJSON<T>(key);
  }
  async setJSON(key: string, value: unknown, opts?: { onlyIfNew?: boolean; ifMatch?: string }) {
    if (this.failInboxWrites && key.includes('/cakto-inbox/')) throw new Error('armazenamento fora do ar');
    if (this.beforeDispatch && key.includes('/orders/') && !!(value as { purchaseDispatchCheckedAt?: string }).purchaseDispatchCheckedAt) {
      const hook = this.beforeDispatch; this.beforeDispatch = undefined; await hook();
    }
    return super.setJSON(key, value, opts);
  }
}

function deps(env: Record<string, string> = {}) {
  const kv = new FlakyKV();
  const d: Deps = {
    kv,
    cfg: loadConfig({ ...ENV, ...env }),
    generate: async () => {
      throw new Error('não usado');
    },
    renderPdf: async () => new Uint8Array(),
    now: () => new Date(NOW),
  };
  const meta: { url: string; body: any }[] = [];
  let metaOk = true;
  const f = async (url: string, init: { body: string }) => {
    meta.push({ url, body: JSON.parse(init.body) });
    return { ok: metaOk, status: metaOk ? 200 : 500 };
  };
  return { d, kv, f, meta, setMetaOk: (v: boolean) => void (metaOk = v) };
}

const STATUS: Record<string, string> = { purchase_approved: 'paid', purchase_refused: 'refused', refund: 'refunded', chargeback: 'chargedback', pix_gerado: 'waiting_payment' };

function caktoOrder(ref: string, over: Record<string, unknown> = {}) {
  return {
    id: 'pedido-cakto-ensaio-1', status: 'paid', offer_type: 'main', callback: ref, baseAmount: 67.9, amount: 68.89, discount: '0.00', currency: 'BRL',
    offer: { id: '4jcq93j', price: 67.9, currency: 'BRL' }, product: { id: 'ca53ff15-b423-4eb9-b685-cd2bfb027e36', short_id: 'x' },
    customer: { name: 'Fulana Ficticia', email: 'fulana@example.com', phone: '11999999999' },
    fbp: 'fb.1.123.456', paidAt: '2026-12-29T21:59:00Z', checkoutUrl: 'https://pay.cakto.com.br/4jcq93j_1257574',
    ...over,
  };
}

function delivery(event: string, data: any, secret = SECRET, ts = Math.floor(NOW / 1000)) {
  // Status coerente com o evento, a não ser que o teste force outro.
  if (data && !('statusForcado' in data)) data = { ...data, status: STATUS[event] ?? data.status };
  if (data && 'statusForcado' in data) {
    const { statusForcado, ...rest } = data;
    data = { ...rest, status: statusForcado };
  }
  const raw = JSON.stringify({ secret: 'nao-usado', event, data });
  const headers = new Headers({ 'x-cakto-timestamp': String(ts), 'x-cakto-signature': caktoSignature(secret, String(ts), raw) });
  return { raw, headers };
}

async function createTestOrder(d: Deps, purchaseChoice?: PurchaseChoice) {
  return createOrder(d, { product: 'plano', diagnosticId: 'dx-ensaio', answers, links: [], email: 'teste@example.com', purchaseChoice });
}
async function newOrder(d: Deps, choice?: PurchaseChoice) {
  const r = await createTestOrder(d, choice);
  expect(r.checkoutUrl).toContain('callback=rdt_');
  return r.order.id;
}

const send = (d: Deps, f: any, x: { raw: string; headers: Headers }) => receiveCakto(d, x.raw, x.headers, f, NOW);

describe('assinatura da Cakto', () => {
  it('confere HMAC de "timestamp.corpo cru" e recusa segredo errado, corpo alterado, sem assinatura ou aviso antigo', async () => {
    const { d, f, kv } = deps();
    const ref = await newOrder(d);
    const ok = delivery('purchase_approved', caktoOrder(ref));
    expect(verifyCakto(SECRET, ok.raw, ok.headers.get('x-cakto-timestamp'), ok.headers.get('x-cakto-signature'), NOW)).toBe(true);
    const errado = delivery('purchase_approved', caktoOrder(ref), 'outro-segredo');
    expect((await send(d, f, errado)).status).toBe(401);
    expect((await send(d, f, { raw: ok.raw.replace('67.9', '6.79'), headers: ok.headers })).status).toBe(401);
    expect((await send(d, f, { raw: ok.raw, headers: new Headers() })).status).toBe(401);
    const antigo = delivery('purchase_approved', caktoOrder(ref), SECRET, Math.floor(NOW / 1000) - 301);
    expect((await send(d, f, antigo)).status).toBe(401);
    expect(await kv.list(inboxPrefix(d))).toEqual([]);
    expect((await getOrder(d, ref))!.status).toBe('aguardando_pagamento');
  });
});

describe('aviso da Cakto direto na Netlify', () => {
  it('Pix gerado não libera nem entra na fila', async () => {
    const { d, f, kv } = deps();
    const ref = await newOrder(d);
    const r = await send(d, f, delivery('pix_gerado', caktoOrder(ref)));
    expect(r.status).toBe(200);
    expect(await kv.list(inboxPrefix(d))).toEqual([]);
    expect((await getOrder(d, ref))!.status).toBe('aguardando_pagamento');
  });

  it('aprovado libera uma vez; o mesmo aviso de novo não libera outra vez; Cakto segue emissora (nenhum Purchase daqui)', async () => {
    const { d, f, meta } = deps();
    const ref = await newOrder(d);
    const r1 = await send(d, f, delivery('purchase_approved', caktoOrder(ref)));
    expect(r1).toMatchObject({ status: 200, body: { results: { 'cakto_pedido-cakto-ensaio-1_purchase_approved': 'feito:atualizado' } } });
    const r2 = await send(d, f, delivery('purchase_approved', caktoOrder(ref)));
    expect(r2.status).toBe(200);
    const o = (await getOrder(d, ref))!;
    expect(o.status).toBe('aguardando_informacoes');
    expect(o.history.filter((h) => h.status === 'aguardando_informacoes')).toHaveLength(1);
    expect(meta).toHaveLength(0);
  });

  it('sem callback do site, oferta fora da lista ou moeda diferente de BRL: ignorado', async () => {
    const { d, f } = deps();
    const ref = await newOrder(d);
    for (const over of [{ callback: null }, { offer: { id: 'outra', price: 67.9, currency: 'BRL' } }, { currency: 'USD' }]) {
      const r = await send(d, f, delivery('purchase_approved', caktoOrder(ref, over)));
      expect(r.status).toBe(200);
      expect((r.body.ignored as string[]).length).toBe(1);
    }
    expect((await getOrder(d, ref))!.status).toBe('aguardando_pagamento');
  });

  it('preço da oferta diferente ou ausente não libera e pede verificação; a taxa do comprador não conta', async () => {
    const { d, f } = deps();
    const ref = await newOrder(d);
    await send(d, f, delivery('purchase_approved', caktoOrder(ref, { offer: { id: '4jcq93j', price: 50, currency: 'BRL' }, baseAmount: 50 })));
    await send(d, f, delivery('purchase_approved', caktoOrder(ref, { id: 'pedido-2', offer: { id: '4jcq93j', currency: 'BRL' } })));
    const o = (await getOrder(d, ref))!;
    expect(o.status).toBe('aguardando_pagamento');
    expect(o.message).toMatch(/valor diferente/);
    expect(translateCakto({ event: 'purchase_approved', data: caktoOrder(ref) }, { productId: 'ca53ff15-b423-4eb9-b685-cd2bfb027e36', offers: ['4jcq93j'], expectedCents: 6790 }).items[0].event.amountCents).toBe(6790);
  });

  it('recusado não libera; aprovado depois libera; reembolso encerra e bloqueia', async () => {
    const { d, f } = deps();
    const ref = await newOrder(d);
    await send(d, f, delivery('purchase_refused', caktoOrder(ref)));
    let o = (await getOrder(d, ref))!;
    expect(statusView(d, o)).toMatchObject({ status: 'aguardando_pagamento', outcome: 'recusado' });
    await send(d, f, delivery('purchase_approved', caktoOrder(ref, { id: 'pedido-2' })));
    o = (await getOrder(d, ref))!;
    expect(o.status).toBe('aguardando_informacoes');
    await send(d, f, delivery('refund', caktoOrder(ref, { id: 'pedido-2' })));
    o = (await getOrder(d, ref))!;
    expect(statusView(d, o)).toMatchObject({ status: 'falha', outcome: 'reembolsado' });
  });

  it('pedido de teste fica separado: a fila e os pedidos do modo test não aparecem no de produção', async () => {
    const { d, f, kv } = deps();
    const ref = await newOrder(d);
    await send(d, f, delivery('purchase_approved', caktoOrder(ref)));
    expect((await kv.list('test/cakto-inbox/')).length).toBe(1);
    expect(await kv.list('production/')).toEqual([]);
  });
});

describe('fila: a Cakto não reenvia 500/503', () => {
  it('armazenamento fora ao aplicar: aviso fica guardado, resposta 200, e o agendamento libera depois, uma vez', async () => {
    const { d, f, kv } = deps();
    const ref = await newOrder(d);
    kv.failOrderReads = 1;
    const r = await send(d, f, delivery('purchase_approved', caktoOrder(ref)));
    expect(r.status).toBe(200);
    expect((await getOrder(d, ref))!.status).toBe('aguardando_pagamento');
    const key = (await kv.list(inboxPrefix(d)))[0];
    expect((await kv.getJSON<InboxEntry>(key))!.value).toMatchObject({ status: 'pendente', attempts: 1 });
    expect(await reconcileCakto(d, f)).toMatchObject({ reprocessados: 1, pendentes: 0 });
    expect((await getOrder(d, ref))!.status).toBe('aguardando_informacoes');
    expect(await reconcileCakto(d, f)).toMatchObject({ reprocessados: 0 });
    const e = (await kv.getJSON<InboxEntry>(key))!.value;
    expect(e.status).toBe('feito');
    expect(JSON.stringify(e)).not.toMatch(/Fulana|fulana@|11999999999/);
  });

  it('não conseguiu nem guardar o aviso: responde 500 e registra alerta só com ids', async () => {
    const { d, f, kv } = deps();
    const ref = await newOrder(d);
    kv.failInboxWrites = true;
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const r = await send(d, f, delivery('purchase_approved', caktoOrder(ref)));
    expect(r.status).toBe(500);
    expect(err).toHaveBeenCalledWith('[entrega-perdida]', 'cakto_pedido-cakto-ensaio-1_purchase_approved', ref);
    err.mockRestore();
  });
});

describe('Purchase pelo servidor (só quando META_CAPI_PURCHASE=true)', () => {
  const ON = { META_CAPI_PURCHASE: 'true', META_CAPI_TOKEN: 'token-ficticio', META_TEST_EVENT_CODE: 'TEST123' };

  it('um Purchase só após pagamento e consentimento explícito, R$ 67,90 BRL, ID opaco e sem nome, e-mail ou telefone', async () => {
    const { d, f, meta, kv } = deps(ON);
    const ref = await newOrder(d, GRANT);
    await send(d, f, delivery('purchase_approved', caktoOrder(ref)));
    await send(d, f, delivery('purchase_approved', caktoOrder(ref)));
    await reconcileCakto(d, f);
    expect(meta).toHaveLength(1);
    const ev = meta[0].body.data[0];
    expect(ev).toMatchObject({ event_name: 'Purchase', event_id: purchaseEventId(ref), event_source_url: 'https://diagnostico.relatoriorda.com.br/checkout', custom_data: { currency: 'BRL', value: 67.9 } });
    expect(meta[0].body.test_event_code).toBe('TEST123');
    expect(Object.keys(ev.user_data).sort()).toEqual(['external_id', 'fbc', 'fbp']);
    expect(ev.user_data.fbp).toBe(COOKIE_FBP);
    expect(ev.user_data.fbc).toBe(COOKIE_FBC);
    expect(ev.custom_data.order_id).toBeUndefined();
    expect(JSON.stringify(meta[0].body)).not.toContain('pedido-cakto-ensaio-1');
    expect(JSON.stringify(meta[0].body)).not.toContain('pay.cakto.com.br');
    expect(JSON.stringify(meta[0].body)).not.toContain(ref);
    expect(JSON.stringify((await kv.getJSON<InboxEntry>((await kv.list(inboxPrefix(d)))[0]))!.value)).not.toContain('fb.1.123.456');
    expect(JSON.stringify(meta[0].body)).not.toMatch(/Fulana|fulana@|11999999999/);
    expect(meta[0].url).toContain('/2018578222100683/events');
  });

  it('recusado, Pix gerado, preço errado e reembolso não mandam Purchase mesmo com opt-in', async () => {
    const { d, f, meta } = deps(ON);
    const ref = await newOrder(d, GRANT);
    await send(d, f, delivery('purchase_refused', caktoOrder(ref)));
    await send(d, f, delivery('pix_gerado', caktoOrder(ref)));
    await send(d, f, delivery('purchase_approved', caktoOrder(ref, { id: 'p-errado', offer: { id: '4jcq93j', price: 1, currency: 'BRL' }, baseAmount: 1 })));
    await send(d, f, delivery('refund', caktoOrder(ref)));
    expect(meta).toHaveLength(0);
  });

  it('Meta fora do ar: o Purchase fica pendente e o agendamento manda uma vez', async () => {
    const { d, f, meta, setMetaOk } = deps(ON);
    const ref = await newOrder(d, GRANT);
    setMetaOk(false);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await send(d, f, delivery('purchase_approved', caktoOrder(ref)));
    expect(await reconcileCakto(d, f)).toMatchObject({ purchasePendente: 1 });
    setMetaOk(true);
    await reconcileCakto(d, f);
    await reconcileCakto(d, f);
    err.mockRestore();
    expect(meta.filter((m) => m.body.data[0].event_name === 'Purchase')).toHaveLength(3);
    // 2 tentativas recusadas pela Meta + 1 aceita; depois de aceito, nunca mais.
    expect(meta.at(-1)!.body.data[0].event_id).toBe(purchaseEventId(ref));
    expect(new Set(meta.map((m) => m.body.data[0].event_time)).size).toBe(1);
  });

  it('ausência, recusa e pedidos antigos não impedem entrega paga nem enviam Purchase', async () => {
    const { d, f, meta } = deps(ON);
    for (const [i, choice] of [undefined, { version: 1, granted: false } as const].entries()) {
      const ref = await newOrder(d, choice);
      await send(d, f, delivery('purchase_approved', caktoOrder(ref, { id: 'deny-' + i })));
      expect((await getOrder(d, ref))!.status).toBe('aguardando_informacoes');
    }
    d.cfg.meta.purchase = false;
    const old = await newOrder(d, GRANT);
    expect((await getOrder(d, old))!.purchaseConsent).toBeUndefined();
    d.cfg.meta.purchase = true;
    await send(d, f, delivery('purchase_approved', caktoOrder(old, { id: 'old' })));
    expect((await getOrder(d, old))!.status).toBe('aguardando_informacoes');
    expect(meta).toHaveLength(0);
  });

  it('revogação autenticada antes da compra apaga cookies e bloqueia Purchase sem interferir na entrega', async () => {
    const { d, f, meta } = deps(ON);
    const r = await createTestOrder(d, GRANT);
    await expect(revokeOrderPurchaseConsent(d, r.order.id, 'token-errado')).rejects.toMatchObject({ code: 'nao_autorizado' });
    expect((await getOrder(d, r.order.id))!.purchaseConsent?.state).toBe('granted');
    expect(await revokeOrderPurchaseConsent(d, r.order.id, r.accessToken)).toBe('revoked');
    expect(await revokeOrderPurchaseConsent(d, r.order.id, r.accessToken)).toBe('revoked');
    expect((await getOrder(d, r.order.id))!.purchaseConsent).toEqual({ version: 1, state: 'revoked', updatedAt: new Date(NOW).toISOString() });
    await send(d, f, delivery('purchase_approved', caktoOrder(r.order.id)));
    expect((await getOrder(d, r.order.id))!.status).toBe('aguardando_informacoes');
    expect(meta).toHaveLength(0);
  });

  it('corrida entre a reserva de envio e uma retirada confirmada não envia Purchase', async () => {
    const { d, f, meta, kv } = deps(ON);
    const r = await createTestOrder(d, GRANT);
    kv.beforeDispatch = async () => { await revokeOrderPurchaseConsent(d, r.order.id, r.accessToken); };
    await send(d, f, delivery('purchase_approved', caktoOrder(r.order.id)));
    await reconcileCakto(d, f);
    expect((await getOrder(d, r.order.id))!.purchaseConsent?.state).toBe('revoked');
    expect(meta).toHaveLength(0);
    const entry = (await kv.getJSON<InboxEntry>((await kv.list(inboxPrefix(d)))[0]))!.value;
    expect(entry.purchase).toBe('suprimido');
  });

  it('retirada, reembolso ou desligamento antes do retry suprimem a fila sem reenvio', async () => {
    for (const reason of ['withdraw', 'refund', 'switch-off']) {
      const { d, f, meta, kv, setMetaOk } = deps(ON);
      const r = await createTestOrder(d, GRANT);
      setMetaOk(false);
      const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      try {
        await send(d, f, delivery('purchase_approved', caktoOrder(r.order.id)));
        expect(meta).toHaveLength(1);
        if (reason === 'withdraw') await revokeOrderPurchaseConsent(d, r.order.id, r.accessToken);
        else if (reason === 'refund') await send(d, f, delivery('refund', caktoOrder(r.order.id)));
        else d.cfg.meta.purchase = false;
        setMetaOk(true);
        await reconcileCakto(d, f);
        d.cfg.meta.purchase = true;
        await reconcileCakto(d, f);
        expect(meta).toHaveLength(1); // no new attempt after the block
        const key = (await kv.list(inboxPrefix(d))).find((s) => s.endsWith('_purchase_approved'))!;
        expect((await kv.getJSON<InboxEntry>(key))!.value.purchase).toBe('suprimido');
      } finally { err.mockRestore(); }
    }
  });

  it('compra aprovada enquanto a chave está desligada não ganha autorização retroativa', async () => {
    const { d, f, meta } = deps(ON);
    const ref = await newOrder(d, GRANT);
    d.cfg.meta.purchase = false;
    await send(d, f, delivery('purchase_approved', caktoOrder(ref)));
    d.cfg.meta.purchase = true;
    await send(d, f, delivery('purchase_approved', caktoOrder(ref)));
    await reconcileCakto(d, f);
    expect(meta).toHaveLength(0);
  });

  it('pedido grátis não adquire autorização nem Purchase', async () => {
    const { d, f, meta } = deps({ ...ON, PAYWALL: 'off' });
    const r = await createTestOrder(d, GRANT);
    expect(r.order.purchaseConsent).toBeUndefined();
    expect(r.checkoutUrl).toBeNull();
    await send(d, f, delivery('purchase_approved', caktoOrder(r.order.id)));
    expect(meta).toHaveLength(0);
  });

  it('somente cookies válidos do pedido autorizado, não campos do webhook ou corpo do navegador', () => {
    const header = '_fbp=' + COOKIE_FBP + '; _fbc=' + COOKIE_FBC + '; email=private@example.com';
    expect(parsePurchaseChoice({ version: 1, granted: true, useSiteCookies: true, fbp: 'body-cookie' }, header, NOW)).toEqual(GRANT);
    expect(parsePurchaseChoice({ version: 1, granted: true, useSiteCookies: false }, header, NOW)).toEqual({ version: 1, granted: true });
    expect(parsePurchaseChoice({ version: 1, granted: false, useSiteCookies: true }, header, NOW)).toEqual({ version: 1, granted: false });
    expect(parsePurchaseChoice({ version: 0, granted: true }, header, NOW)).toBeUndefined();
    expect(parsePurchaseChoice({ version: 1, granted: 'true' }, header, NOW)).toBeUndefined();
    expect(parsePurchaseChoice({ version: 1, granted: true, useSiteCookies: true }, '_fbp=' + COOKIE_FBP + '; _fbp=' + COOKIE_FBP + '; _fbc=private@example.com', NOW)).toEqual({ version: 1, granted: true });
  });

  it('com a chave desligada (padrão), nunca manda Purchase', async () => {
    expect(loadConfig(ENV).meta.purchase).toBe(false);
    const p = purchasePayload({ orderId: 'x', paidAt: new Date(NOW).toISOString(), publicBaseUrl: 'https://diagnostico.relatoriorda.com.br/?email=example' }, 6790, Math.floor(NOW / 1000))!;
    expect(p.data[0].event_id).toBe(purchaseEventId('x'));
    expect(p.data[0].custom_data.value).toBe(67.9);
    expect(p.data[0].event_source_url).toBe('https://diagnostico.relatoriorda.com.br/checkout');
    expect(purchasePayload({ orderId: 'x', paidAt: new Date(NOW - 8 * 86400_000).toISOString(), publicBaseUrl: 'https://diagnostico.relatoriorda.com.br' }, 6790, Math.floor(NOW / 1000))).toBeNull();
  });
});

describe('eventos do site pela API de Conversões', () => {
  const ORIGIN = 'https://diagnostico.relatoriorda.com.br';
  const lead = { event_name: 'Lead', event_id: 'lead_dx-ensaio-abc123', event_source_url: `${ORIGIN}/diagnostico?x=1`, custom_data: { content_name: 'Diagnóstico gratuito', email: 'x@y.z' }, fbp: 'fb.1.2.3' };

  it('Lead avulso do navegador é recusado; ViewContent passa sem campos extras e sem a query da página', () => {
    expect(parseBrowserEvent(lead, ORIGIN)).toBeNull();
    const ev = parseBrowserEvent({ ...lead, event_name: 'ViewContent', event_id: 'abc12345-xyz' }, ORIGIN)!;
    expect(ev).toMatchObject({ event_name: 'ViewContent', event_source_url: `${ORIGIN}/diagnostico`, custom_data: { content_name: 'Diagnóstico gratuito' } });
    expect(JSON.stringify(browserPayload(ev, '1.2.3.4', 'ua', 1))).not.toMatch(/x@y\.z/);
  });

  it('Purchase vindo do navegador, outra origem ou id inválido: recusado', () => {
    expect(parseBrowserEvent({ ...lead, event_name: 'Purchase' }, ORIGIN)).toBeNull();
    expect(parseBrowserEvent({ ...lead, event_source_url: 'https://outro.site/x' }, ORIGIN)).toBeNull();
    expect(parseBrowserEvent({ ...lead, event_id: 'x' }, ORIGIN)).toBeNull();
  });
});

describe('Cakto rígida e fechada por padrão (caso negativo prova a proteção)', () => {
  it('sem produto ou ofertas configurados: nada passa, mesmo com assinatura válida', async () => {
    const { d, f } = deps({ CAKTO_PRODUCT_ID: '', CAKTO_ALLOWED_OFFERS: '', PAYWALL: 'off' });
    const { d: dOn } = deps();
    const ref = await newOrder(dOn);
    const r = await send(d, f, delivery('purchase_approved', caktoOrder(ref)));
    expect(r.status).toBe(200);
    expect(r.body.ignored).toEqual(['produto ou ofertas da Cakto não configurados: nada é aceito']);
    expect(() => loadConfig({ ...ENV, CAKTO_PRODUCT_ID: '' })).toThrow(/CAKTO_PRODUCT_ID/);
    expect(() => loadConfig({ ...ENV, CAKTO_ALLOWED_OFFERS: '' })).toThrow(/CAKTO_ALLOWED_OFFERS/);
  });

  it('outro produto, order bump, moeda ausente, status diferente de paid: não libera', async () => {
    const { d, f } = deps();
    const ref = await newOrder(d);
    const casos = [
      caktoOrder(ref, { product: { id: 'outro-produto' } }),
      caktoOrder(ref, { offer_type: 'orderbump' }),
      caktoOrder(ref, { currency: undefined }),
      caktoOrder(ref, { offer: { id: '4jcq93j', price: 67.9, currency: 'USD' } }),
      caktoOrder(ref, { statusForcado: 'waiting_payment' }),
    ];
    for (const c of casos) {
      const r = await send(d, f, delivery('purchase_approved', c));
      expect((r.body.ignored as string[]).length).toBe(1);
    }
    expect((await getOrder(d, ref))!.status).toBe('aguardando_pagamento');
  });

  it('valor: desconto, valor cobrado menor ou valor antes de desconto diferente não liberam; taxa do comprador acima do preço libera', async () => {
    const { d, f } = deps();
    const ref = await newOrder(d);
    for (const over of [{ id: 'a', discount: '10.00', amount: 57.9 }, { id: 'b', amount: 60 }, { id: 'c', baseAmount: 77.9 }, { id: 'e', amount: null }]) {
      await send(d, f, delivery('purchase_approved', caktoOrder(ref, over)));
    }
    let o = (await getOrder(d, ref))!;
    expect(o.status).toBe('aguardando_pagamento');
    expect(o.message).toMatch(/valor diferente/);
    await send(d, f, delivery('purchase_approved', caktoOrder(ref, { id: 'f', amount: 68.89 })));
    o = (await getOrder(d, ref))!;
    expect(o.status).toBe('aguardando_informacoes');
    expect(o.payment).toMatchObject({ txId: 'f', amountCents: 6790 });
  });

  it('"Enviar teste" da Cakto (exemplo fixo, sem nosso callback): 200 e nada liberado', async () => {
    const { d, f, kv } = deps();
    const exemplo = { id: 'b3df956e-1998-4322-b091-ac0c54f7b4ba', status: 'paid', offer_type: 'main', callback: '8f31c9e7', baseAmount: 5, amount: 5, currency: 'BRL', discount: '0.00', product: { id: 'cd287b31-d4b7-4e94-858a-96e05ce2f4a2' }, offer: { id: 'a8BcHrY', price: 5, currency: 'BRL' } };
    const r = await send(d, f, delivery('purchase_approved', exemplo));
    expect(r.status).toBe(200);
    expect(await kv.list(inboxPrefix(d))).toEqual([]);
  });
});

describe('pedido preso à transação da Cakto', () => {
  it('reembolso ou chargeback de outra compra com o mesmo callback não encerra o pedido', async () => {
    const { d, f } = deps();
    const ref = await newOrder(d);
    await send(d, f, delivery('purchase_approved', caktoOrder(ref, { id: 'tx-boa' })));
    await send(d, f, delivery('refund', caktoOrder(ref, { id: 'tx-outra' })));
    await send(d, f, delivery('chargeback', caktoOrder(ref, { id: 'tx-outra-2' })));
    const o = (await getOrder(d, ref))!;
    expect(o.status).toBe('aguardando_informacoes');
    expect(o.payment!.txId).toBe('tx-boa');
    await send(d, f, delivery('chargeback', caktoOrder(ref, { id: 'tx-boa', statusForcado: 'MED' })));
    expect(statusView(d, (await getOrder(d, ref))!)).toMatchObject({ status: 'falha', outcome: 'reembolsado' });
  });

  it('segunda aprovação de outra transação não troca o vínculo nem manda outro Purchase', async () => {
    const { d, f, meta } = deps({ META_CAPI_PURCHASE: 'true', META_CAPI_TOKEN: 'token-ficticio' });
    const ref = await newOrder(d, GRANT);
    await send(d, f, delivery('purchase_approved', caktoOrder(ref, { id: 'tx-1' })));
    await send(d, f, delivery('purchase_approved', caktoOrder(ref, { id: 'tx-2' })));
    const o = (await getOrder(d, ref))!;
    expect(o.payment!.txId).toBe('tx-1');
    expect(o.history.some((h) => /Outra transação aprovada \(tx-2\)/.test(h.note ?? ''))).toBe(true);
    expect(meta).toHaveLength(1);
    expect(meta[0].body.data[0].event_id).toBe(purchaseEventId(ref));
  });

  it('reembolso chegou antes da aprovação (fora de ordem): a aprovação dessa transação não libera', async () => {
    const { d, f } = deps();
    const ref = await newOrder(d);
    await send(d, f, delivery('refund', caktoOrder(ref, { id: 'tx-x' })));
    await send(d, f, delivery('purchase_approved', caktoOrder(ref, { id: 'tx-x' })));
    const o = (await getOrder(d, ref))!;
    expect(o.status).toBe('aguardando_pagamento');
    expect(o.refundedTx).toEqual(['tx-x']);
  });

  it('recusa atrasada depois da aprovação não muda nada; aviso duplicado de reembolso conta uma vez', async () => {
    const { d, f } = deps();
    const ref = await newOrder(d);
    await send(d, f, delivery('purchase_approved', caktoOrder(ref, { id: 'tx-1' })));
    await send(d, f, delivery('purchase_refused', caktoOrder(ref, { id: 'tx-1' })));
    expect((await getOrder(d, ref))!.status).toBe('aguardando_informacoes');
    await send(d, f, delivery('refund', caktoOrder(ref, { id: 'tx-1' })));
    await send(d, f, delivery('refund', caktoOrder(ref, { id: 'tx-1' })));
    const o = (await getOrder(d, ref))!;
    expect(o.history.filter((h) => h.note === 'Reembolso registrado.')).toHaveLength(1);
  });

  it('corrida: aprovação e reembolso da mesma compra ao mesmo tempo terminam reembolsados', async () => {
    const { d, f } = deps();
    const ref = await newOrder(d);
    await Promise.all([send(d, f, delivery('purchase_approved', caktoOrder(ref, { id: 'tx-1' }))), send(d, f, delivery('refund', caktoOrder(ref, { id: 'tx-1' })))]);
    await reconcileCakto(d, f);
    const o = (await getOrder(d, ref))!;
    // Em qualquer ordem: se o reembolso chegou primeiro, a aprovação não libera; se depois, encerra.
    expect(o.status === 'falha' || (o.status === 'aguardando_pagamento' && o.refundedTx?.includes('tx-1'))).toBe(true);
  });
});
