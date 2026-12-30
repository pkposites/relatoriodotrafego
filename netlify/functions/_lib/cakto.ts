import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PaymentEvent } from './payment';

/**
 * Webhook da Cakto, direto na Netlify (sem Worker).
 * Assinatura: cabeçalho X-Cakto-Signature = "v1=" + HMAC-SHA256(segredo, "{X-Cakto-Timestamp}.{corpo cru}")
 * (docs.cakto.com.br/conceitos/webhooks). Aviso com mais de 5 minutos é recusado.
 */

export function caktoSignature(secret: string, timestamp: string, rawBody: string) {
  return `v1=${createHmac('sha256', secret).update(`${timestamp}.${rawBody}`, 'utf8').digest('hex')}`;
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Aceita a lista "v1=...,v2=..." e compara só a v1, em tempo constante. */
export function verifyCakto(secret: string, rawBody: string, timestamp: string | null, signature: string | null, nowMs = Date.now(), toleranceS = 300) {
  if (!secret || !timestamp || !signature || !/^\d{9,11}$/.test(timestamp)) return false;
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > toleranceS) return false;
  const expected = caktoSignature(secret, timestamp, rawBody);
  return signature.split(',').map((s) => s.trim()).some((s) => s.startsWith('v1=') && safeEqual(s, expected));
}

/** Evento → efeito, e o status do pedido que a Cakto tem que mandar junto (docs: campo data.status). */
const EVENT_MAP: Record<string, { type: PaymentEvent['type']; status: string[] }> = {
  purchase_approved: { type: 'pago', status: ['paid'] },
  purchase_refused: { type: 'recusado', status: ['refused'] },
  refund: { type: 'reembolsado', status: ['refunded'] },
  // O chargeback também sai no pré-chargeback e no MED do Pix, com status "MED".
  chargeback: { type: 'reembolsado', status: ['chargedback', 'MED'] },
};

/** Só o necessário para conciliar e, se ligado, mandar o Purchase. Sem nome, e-mail, telefone ou documento. */
export interface CaktoOrderSlim {
  id: string;
  offerId: string;
  offerPrice: number | null;
  paidAt?: string;
  fbp?: string;
  fbc?: string;
  checkoutUrl?: string;
}

export interface CaktoItem {
  event: PaymentEvent;
  order: CaktoOrderSlim;
}

export interface CaktoRules {
  /** data.product.id deste produto na Cakto. Vazio = nada é aceito (fechado por padrão). */
  productId: string;
  /** data.offer.id aceitos. Vazio = nada é aceito (fechado por padrão). */
  offers: string[];
  /** Preço esperado em centavos (R$ 67,90 = 6790). */
  expectedCents: number;
}

const ORDER_REF = /^rdt_[A-Za-z0-9_-]{6,40}$/;
const str = (v: unknown, max = 200) => (typeof v === 'string' && v.length <= max ? v : undefined);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : null);
const cents = (v: number) => Math.round(v * 100);

/**
 * Valor que conta para liberar o pedido, em centavos, ou null quando não dá para conferir.
 * Regras: baseAmount (valor antes de desconto) e offer.price iguais ao preço esperado; sem desconto;
 * amount (valor cobrado) presente e não menor que o preço (a diferença para cima é taxa do comprador
 * ou juros, que não entram no valor da venda). Qualquer coisa fora disso: null → não libera.
 */
export function settledCents(o: Record<string, any>, expectedCents: number): number | null {
  const base = num(o.baseAmount);
  const price = num(o.offer?.price);
  const charged = num(o.amount);
  const discount = o.discount === null || o.discount === undefined ? 0 : num(o.discount);
  if (base === null || price === null || charged === null || discount === null) return null;
  if (cents(base) !== expectedCents || cents(price) !== expectedCents) return null;
  if (cents(discount) !== 0) return null;
  if (cents(charged) < expectedCents) return null;
  return expectedCents;
}

/**
 * Traduz uma entrega da Cakto em eventos de pagamento do site. Fechado por padrão:
 * sem produto e ofertas configurados, nada passa. Exige o evento com o status certo,
 * o produto e a oferta oficiais, oferta principal (não order bump/upsell), moeda BRL
 * explícita, o callback rdt_ do site e, na aprovação, o valor conferido.
 */
export function translateCakto(payload: unknown, rules: CaktoRules): { items: CaktoItem[]; ignored: string[] } {
  const p = (payload ?? {}) as { event?: string; data?: unknown };
  const map = EVENT_MAP[p.event ?? ''];
  const items: CaktoItem[] = [];
  const ignored: string[] = [];
  if (!map) return { items, ignored: [`evento ${String(p.event).slice(0, 40)} sem efeito no pedido`] };
  if (!rules.productId || !rules.offers.length) return { items, ignored: ['produto ou ofertas da Cakto não configurados: nada é aceito'] };
  const list = (Array.isArray(p.data) ? p.data : [p.data]).filter(Boolean) as Record<string, any>[];
  for (const o of list) {
    const id = str(o?.id, 80);
    if (!id) { ignored.push('pedido sem id'); continue; }
    if (!map.status.includes(String(o.status))) { ignored.push(`pedido ${id} com status ${String(o.status).slice(0, 20)} para ${p.event}`); continue; }
    if (str(o.product?.id, 80) !== rules.productId) { ignored.push(`pedido ${id} de outro produto`); continue; }
    const offerId = str(o.offer?.id, 80) ?? '';
    if (!rules.offers.includes(offerId)) { ignored.push(`pedido ${id} com oferta ${offerId || 'sem id'} fora da lista`); continue; }
    if (o.offer_type !== undefined && o.offer_type !== 'main') { ignored.push(`pedido ${id} é ${String(o.offer_type).slice(0, 12)}, não a oferta principal`); continue; }
    if (String(o.currency ?? '').toUpperCase() !== 'BRL' || (o.offer?.currency !== undefined && String(o.offer.currency).toUpperCase() !== 'BRL')) {
      ignored.push(`pedido ${id} sem moeda BRL explícita`);
      continue;
    }
    const ref = str(o.callback, 60) ?? '';
    if (!ORDER_REF.test(ref)) { ignored.push(`pedido ${id} sem referência do site`); continue; }
    const amountCents = map.type === 'pago' ? settledCents(o, rules.expectedCents) : null;
    items.push({
      event: { eventId: `cakto_${id}_${p.event}`, type: map.type, orderRef: ref, amountCents, txId: id },
      order: {
        id,
        offerId,
        offerPrice: num(o.offer?.price),
        paidAt: str(o.paidAt, 40),
        fbp: str(o.fbp)?.startsWith('fb.') ? o.fbp : undefined,
        fbc: str(o.fbc)?.startsWith('fb.') ? o.fbc : undefined,
        checkoutUrl: str(o.checkoutUrl, 300),
      },
    });
  }
  return { items, ignored };
}
