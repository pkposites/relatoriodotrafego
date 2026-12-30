import { purchasePayload, sendCapi, type Fetch } from './capi';
import { translateCakto, verifyCakto, type CaktoOrderSlim } from './cakto';
import { canEmitPurchase, claimPurchaseDispatch, getOrder, handlePayment, type Deps } from './orders';
import type { PaymentEvent } from './payment';

/**
 * Fila de avisos da Cakto no Netlify Blobs. A Cakto não reenvia aviso que recebeu 500/503,
 * então todo aviso válido é gravado ANTES de ser aplicado; se a aplicação falhar, o
 * agendamento (payment-reconcile, a cada 5 min) tenta de novo. Uma entrada por evento,
 * auditável pelo id do evento e do pedido. Sem nome, e-mail ou telefone do comprador.
 */

export const MAX_ATTEMPTS = 20;

export interface InboxEntry {
  eventId: string;
  event: PaymentEvent;
  order: CaktoOrderSlim;
  receivedAt: string;
  status: 'pendente' | 'feito' | 'desistiu';
  attempts: number;
  result?: string;
  lastError?: string;
  /** Purchase pelo servidor: só existe quando META_CAPI_PURCHASE=true e o pedido foi liberado agora. */
  purchase?: 'pendente' | 'enviando' | 'enviado' | 'desistiu' | 'suprimido';
  purchaseAttempts?: number;
  history: { at: string; note: string }[];
}

const env = (d: Deps) => (d.cfg.mode === 'production' ? 'production' : 'test');
export const inboxPrefix = (d: Deps) => `${env(d)}/cakto-inbox/`;
const key = (d: Deps, eventId: string) => `${inboxPrefix(d)}${eventId}`;
const now = (d: Deps) => (d.now ? d.now() : new Date());

/** Grava com concorrência otimista. Devolve a versão gravada, ou null se outra execução mexeu antes. */
async function save(d: Deps, k: string, etag: string, e: InboxEntry): Promise<boolean> {
  return d.kv.setJSON(k, e, { ifMatch: etag });
}

/** Aplica (ou reaplica) uma entrada da fila. Idempotente: o pedido só muda uma vez por evento. */
export async function processEntry(d: Deps, k: string, f: Fetch): Promise<InboxEntry | null> {
  let cur = await d.kv.getJSON<InboxEntry>(k);
  if (!cur) return null;
  let e = structuredClone(cur.value);
  const t = now(d).toISOString();
  if (e.status === 'pendente') {
    try {
      const r = await handlePayment(d, e.event);
      // Só a aprovação que liberou o pedido AGORA, com valor conferido e transação presa ao pedido.
      const approved = e.event.type === 'pago' && r.released === true;
      // An eligible transaction marker is recorded atomically at the original payment
      // confirmation, not retroactively. A queue write failure can safely recover it.
      // Do not mark the inbox done until this read has succeeded.
      if (e.event.type === 'pago' && e.event.txId) {
        const paid = r.order ?? await getOrder(d, e.event.orderRef);
        if (canEmitPurchase(d, paid, e.event.txId)) e.purchase = 'pendente';
      }
      e.status = 'feito';
      e.result = r.result;
      e.history.push({ at: t, note: `aplicado: ${r.result}${approved ? ' (pedido liberado)' : ''}` });
    } catch (err) {
      e.attempts += 1;
      e.lastError = err instanceof Error ? err.message.slice(0, 200) : 'erro';
      e.history.push({ at: t, note: `falhou (tentativa ${e.attempts})` });
      if (e.attempts >= MAX_ATTEMPTS) {
        e.status = 'desistiu';
        console.error('[pagamento-desistiu]', e.eventId, e.event.orderRef);
      } else if (e.attempts >= 3) console.error('[pagamento-pendente]', e.eventId, e.event.orderRef, e.attempts);
    }
    if (!(await save(d, k, cur.etag, e))) return (await d.kv.getJSON<InboxEntry>(k))?.value ?? null;
    cur = (await d.kv.getJSON<InboxEntry>(k))!;
    e = structuredClone(cur.value);
  }
  if (!d.cfg.meta.purchase && (e.purchase === 'pendente' || e.purchase === 'enviando')) {
    // Switch off is fail-closed even for previously queued events; never backfill them.
    e.purchase = 'suprimido';
    e.history.push({ at: now(d).toISOString(), note: 'Purchase: chave desligada' });
    await save(d, k, cur.etag, e);
    return e;
  }
  if (e.purchase === 'pendente' || (e.purchase === 'enviando' && e.history.at(-1) && Date.parse(e.history.at(-1)!.at) < now(d).getTime() - 10 * 60_000)) {
    // Reserva o envio antes de mandar, para duas execuções não mandarem juntas (a Meta ainda deduplica pelo id).
    e.purchase = 'enviando';
    e.history.push({ at: now(d).toISOString(), note: 'Purchase: enviando' });
    if (!(await save(d, k, cur.etag, e))) return (await d.kv.getJSON<InboxEntry>(k))?.value ?? null;
    cur = (await d.kv.getJSON<InboxEntry>(k))!;
    e = structuredClone(cur.value);
    const order = await claimPurchaseDispatch(d, e.event.orderRef, e.event.txId);
    if (!order) {
      e.purchase = 'suprimido';
      e.history.push({ at: now(d).toISOString(), note: 'Purchase: sem autorização vigente ou pagamento elegível' });
      await save(d, k, cur.etag, e);
      return e;
    }
    const nowS = Math.floor(now(d).getTime() / 1000);
    const providerPaidAt = e.order.paidAt ? Date.parse(e.order.paidAt) : NaN;
    const paidAt = Number.isFinite(providerPaidAt) && providerPaidAt <= nowS * 1000 && providerPaidAt >= Date.parse(order.createdAt) ? e.order.paidAt! : order.payment.at;
    const payload = purchasePayload({ orderId: order.id, paidAt, publicBaseUrl: d.cfg.publicBaseUrl, fbp: order.purchaseConsent.fbp, fbc: order.purchaseConsent.fbc }, order.payment.amountCents, nowS, d.cfg.meta.testEventCode || undefined);
    if (!payload) {
      e.purchase = 'suprimido';
      e.history.push({ at: now(d).toISOString(), note: 'Purchase: data ou origem não elegível' });
      await save(d, k, cur.etag, e);
      return e;
    }
    // The only external send; grant and refund were rechecked after the CAS.
    const ok = await sendCapi(f, d.cfg.meta, payload);
    e.purchaseAttempts = (e.purchaseAttempts ?? 0) + 1;
    e.purchase = ok ? 'enviado' : e.purchaseAttempts >= MAX_ATTEMPTS ? 'desistiu' : 'pendente';
    e.history.push({ at: now(d).toISOString(), note: `Purchase: ${e.purchase}` });
    if (!ok) console.error('[purchase-pendente]', e.eventId, e.purchaseAttempts);
    await save(d, k, cur.etag, e);
  }
  return e;
}

/** Webhook da Cakto: confere, grava na fila, aplica. 200 só quando o aviso está guardado. */
export async function receiveCakto(d: Deps, raw: string, headers: Headers, f: Fetch, nowMs = Date.now()): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!verifyCakto(d.cfg.payment.webhookSecret, raw, headers.get('x-cakto-timestamp'), headers.get('x-cakto-signature'), nowMs)) {
    return { status: 401, body: { error: 'Assinatura inválida.' } };
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return { status: 400, body: { error: 'Corpo inválido.' } };
  }
  const { items, ignored } = translateCakto(payload, { productId: d.cfg.payment.caktoProductId, offers: d.cfg.payment.caktoAllowedOffers, expectedCents: d.cfg.payment.expectedCents.plano });
  const results: Record<string, string> = {};
  let lost = false;
  for (const it of items) {
    const k = key(d, it.event.eventId);
    const entry: InboxEntry = { eventId: it.event.eventId, event: it.event, order: it.order, receivedAt: new Date(nowMs).toISOString(), status: 'pendente', attempts: 0, history: [{ at: new Date(nowMs).toISOString(), note: 'recebido' }] };
    try {
      await d.kv.setJSON(k, entry, { onlyIfNew: true }); // aviso repetido: mantém a entrada original
    } catch {
      lost = true;
      console.error('[entrega-perdida]', it.event.eventId, it.event.orderRef);
      continue;
    }
    const done = await processEntry(d, k, f).catch(() => null);
    results[it.event.eventId] = done ? `${done.status}${done.result ? `:${done.result}` : ''}` : 'na_fila';
  }
  if (lost) return { status: 500, body: { error: 'Falha ao guardar o aviso.', results } };
  return { status: 200, body: { ok: true, results, ignored } };
}

/** Reprocessa o que ficou pendente. Devolve só contagens (para o monitor). */
export async function reconcileCakto(d: Deps, f: Fetch) {
  const keys = await d.kv.list(inboxPrefix(d));
  const counts = { total: keys.length, pendentes: 0, desistiu: 0, purchasePendente: 0, reprocessados: 0 };
  for (const k of keys) {
    const cur = await d.kv.getJSON<InboxEntry>(k);
    if (!cur) continue;
    const v = cur.value;
    if (v.status === 'pendente' || v.purchase === 'pendente' || v.purchase === 'enviando') {
      counts.reprocessados += 1;
      const e = await processEntry(d, k, f).catch(() => null);
      if (!e || e.status === 'pendente') counts.pendentes += 1;
      if (e?.purchase === 'pendente' || e?.purchase === 'enviando') counts.purchasePendente += 1;
      if (e?.status === 'desistiu' || e?.purchase === 'desistiu') counts.desistiu += 1;
    } else if (v.status === 'desistiu' || v.purchase === 'desistiu') counts.desistiu += 1;
  }
  if (counts.pendentes || counts.desistiu || counts.purchasePendente) console.error('[fila-cakto]', JSON.stringify(counts));
  return counts;
}
