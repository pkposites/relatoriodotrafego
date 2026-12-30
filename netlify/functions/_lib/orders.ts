import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { GenerateResult } from '../../../src/ai/generate';
import { buildModelInput, type ModelInput } from '../../../src/ai/modelInput';
import type { PlanOutput } from '../../../src/ai/outputSchema';
import { validatePlan } from '../../../src/ai/validate';
import { buildDiagnostic } from '../../../src/domain/diagnostic';
import { isComplete } from '../../../src/domain/questionnaire';
import type { Answers, LinkEvidence, MetricsInput } from '../../../src/domain/types';
import { VERSIONS } from '../../../src/domain/versions';
import { buildPlanDocument } from '../../../src/pdf/planDocument';
import { businessLabel } from '../../../src/lib/planBuilder';
import type { ServerConfig } from './config';
import type { PaymentEvent } from './payment';
import { PURCHASE_CONSENT_VERSION, recordPurchaseChoice, type PurchaseChoice, type PurchaseConsent } from './purchaseConsent';
import type { KV } from './store';

export type OrderStatus = 'aguardando_pagamento' | 'aguardando_informacoes' | 'gerando' | 'concluido' | 'falha';
export type Product = 'plano' | 'especialista';

export interface Order {
  id: string;
  env: 'test' | 'production';
  product: Product;
  createdAt: string;
  updatedAt: string;
  status: OrderStatus;
  tokenHash: string;
  expectedCents: number;
  diagnostic: { id: string; answers: Answers; links: LinkEvidence[] };
  deepening?: Answers;
  metrics?: MetricsInput;
  paymentEventIds: string[];
  generation: { runs: number; lockUntil?: string; mode?: 'ia' | 'deterministico'; model?: string; promptVersion?: string; warnings?: string[]; lastError?: string };
  pdfKey?: string;
  message?: string;
  history: { at: string; status: OrderStatus; note?: string }[];
  /** "gratuito" = liberado sem pagamento (PAYWALL=off), dentro dos limites diários. */
  access?: 'pago' | 'gratuito';
  /** Último desfecho de pagamento que a tela precisa explicar (recusa ou reembolso). */
  outcome?: 'recusado' | 'reembolsado';
  /** Transação do provedor que liberou o pedido. Só ela pode reembolsar ou estornar o pedido. */
  payment?: { txId: string; at: string; amountCents: number; purchaseAuthorizedAtApproval?: boolean };
  /** Separate optional advertising choice; absent/old orders are not authorized. */
  purchaseConsent?: PurchaseConsent;
  purchaseDispatchCheckedAt?: string;
  /** Transações reembolsadas antes de qualquer liberação (aviso fora de ordem): nunca liberam depois. */
  refundedTx?: string[];
}

export interface Deps {
  kv: KV;
  cfg: ServerConfig;
  /** Geração com IA (injetada). */
  generate: (input: ModelInput) => Promise<GenerateResult>;
  renderPdf: (doc: ReturnType<typeof buildPlanDocument>) => Promise<Uint8Array>;
  /** Cria o link de pagamento do pedido no provedor (Mercado Pago). Sem ele, usa o link fixo da configuração. */
  createCheckout?: (input: { orderId: string; product: Product; amountCents: number; email: string }) => Promise<string>;
  now?: () => Date;
}

export const PRODUCT_TITLES: Record<Product, string> = {
  plano: 'Plano de Ação do Tráfego',
  especialista: 'Diagnóstico com Especialista',
};

export const MAX_GENERATION_RUNS = 3;
const LOCK_MS = 15 * 60 * 1000;
const env = (d: Deps): Order['env'] => (d.cfg.mode === 'production' ? 'production' : 'test');
const now = (d: Deps) => (d.now ? d.now() : new Date());
const k = {
  order: (d: Deps, id: string) => `${env(d)}/orders/${id}`,
  event: (d: Deps, id: string) => `${env(d)}/payment-events/${id}`,
  contact: (d: Deps, id: string) => `${env(d)}/contacts/${id}`,
  pdf: (d: Deps, id: string) => `${env(d)}/pdf/${id}.pdf`,
};
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export class OrderError extends Error {
  constructor(public code: 'nao_encontrado' | 'nao_autorizado' | 'estado_invalido' | 'dados_invalidos' | 'limite', message: string) {
    super(message);
  }
}

/* ------------------------------ leitura e escrita ------------------------------ */

export async function getOrder(d: Deps, id: string): Promise<Order | null> {
  return (await d.kv.getJSON<Order>(k.order(d, id)))?.value ?? null;
}

/** Atualização com concorrência otimista (ETag). Retorna null se `fn` decidir não alterar. */
async function updateOrder(d: Deps, id: string, fn: (o: Order) => Order | null): Promise<Order | null> {
  for (let i = 0; i < 6; i++) {
    const cur = await d.kv.getJSON<Order>(k.order(d, id));
    if (!cur) throw new OrderError('nao_encontrado', 'Pedido não encontrado.');
    const next = fn(structuredClone(cur.value));
    if (!next) return null;
    next.updatedAt = now(d).toISOString();
    if (await d.kv.setJSON(k.order(d, id), next, { ifMatch: cur.etag })) return next;
  }
  throw new Error('Conflito ao atualizar o pedido.');
}

function setStatus(o: Order, status: OrderStatus, at: Date, note?: string): Order {
  o.status = status;
  o.history.push({ at: at.toISOString(), status, note });
  return o;
}

export function authorize(o: Order, token: string) {
  const a = Buffer.from(o.tokenHash, 'hex');
  const b = Buffer.from(sha(token ?? ''), 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new OrderError('nao_autorizado', 'Acesso não autorizado.');
}

/* ------------------------------ limites do acesso gratuito ------------------------------ */

/** Dia no horário de Brasília (UTC-3): os limites zeram à meia-noite local. */
export const quotaDay = (t: Date) => new Date(t.getTime() - 3 * 3600_000).toISOString().slice(0, 10);

/** E-mail canônico: sem maiúsculas, sem "+apelido" e, no Gmail, sem pontos. Evita driblar o limite com variações. */
export function canonicalEmail(email: string) {
  const [local = '', domain = ''] = email.trim().toLowerCase().split('@');
  let l = local.split('+')[0];
  const dom = domain === 'googlemail.com' ? 'gmail.com' : domain;
  if (dom === 'gmail.com') l = l.replace(/\./g, '');
  return `${l}@${dom}`;
}

/** Reserva uma unidade de um contador diário (concorrência otimista). false = limite atingido. */
async function take(d: Deps, key: string, limit: number): Promise<boolean> {
  for (let i = 0; i < 8; i++) {
    const cur = await d.kv.getJSON<{ count: number }>(key);
    const count = cur?.value.count ?? 0;
    if (count >= limit) return false;
    const ok = cur ? await d.kv.setJSON(key, { count: count + 1 }, { ifMatch: cur.etag }) : await d.kv.setJSON(key, { count: 1 }, { onlyIfNew: true });
    if (ok) return true;
  }
  throw new Error('Conflito ao reservar o limite diário.');
}

async function release(d: Deps, key: string) {
  for (let i = 0; i < 8; i++) {
    const cur = await d.kv.getJSON<{ count: number }>(key);
    if (!cur || cur.value.count <= 0) return;
    if (await d.kv.setJSON(key, { count: cur.value.count - 1 }, { ifMatch: cur.etag })) return;
  }
}

/**
 * Reserva o acesso gratuito: por e-mail, por IP e o total do dia. Se uma reserva
 * falhar, devolve as anteriores. O total do dia limita o gasto máximo com IA.
 */
export async function reserveFreeAccess(d: Deps, email: string, ip: string) {
  const day = quotaDay(now(d));
  const h = (v: string) => createHash('sha256').update(`${d.cfg.internalSecret}:${v}`).digest('hex').slice(0, 32);
  const steps: { key: string; limit: number; message: string }[] = [
    { key: `${env(d)}/quota/${day}/email/${h(canonicalEmail(email))}`, limit: d.cfg.free.perEmailDay, message: 'Este e-mail já usou o plano gratuito hoje. Tente novamente amanhã.' },
    { key: `${env(d)}/quota/${day}/ip/${h(ip || 'desconhecido')}`, limit: d.cfg.free.perIpDay, message: 'Limite de planos gratuitos desta conexão atingido hoje. Tente novamente amanhã.' },
    { key: `${env(d)}/quota/${day}/total`, limit: d.cfg.free.dailyLimit, message: 'Os planos gratuitos de hoje acabaram. Volte amanhã: as vagas renovam à meia-noite.' },
  ];
  const taken: string[] = [];
  for (const s of steps) {
    if (await take(d, s.key, s.limit)) taken.push(s.key);
    else {
      for (const k of taken) await release(d, k);
      throw new OrderError('limite', s.message);
    }
  }
}

/* ------------------------------ criação ------------------------------ */

const MAX_PAYLOAD = 60_000;

export async function createOrder(d: Deps, input: { product: Product; diagnosticId: string; answers: Answers; links: LinkEvidence[]; email: string; clientIp?: string; purchaseChoice?: PurchaseChoice }) {
  if (!['plano', 'especialista'].includes(input.product)) throw new OrderError('dados_invalidos', 'Produto inválido.');
  if (!input.answers || !isComplete(input.answers)) throw new OrderError('dados_invalidos', 'Diagnóstico incompleto.');
  if (JSON.stringify(input.answers).length > MAX_PAYLOAD) throw new OrderError('dados_invalidos', 'Respostas grandes demais.');
  if (!/^\S+@\S+\.\S+$/.test(input.email ?? '') || input.email.length > 200) throw new OrderError('dados_invalidos', 'E-mail inválido.');
  const free = !d.cfg.paywall && input.product === 'plano';
  const checkoutBase = d.cfg.payment.checkoutUrls[input.product];
  if (!free && !d.createCheckout && !checkoutBase) throw new OrderError('dados_invalidos', 'Produto indisponível no momento.');
  // Links: só registrados como "informado". Nunca são acessados pelo servidor.
  const links = (input.links ?? []).slice(0, 3).filter((l) => /^https?:\/\//i.test(l.url) && l.url.length <= 300).map((l) => ({ url: l.url, status: 'informado' as const }));
  // Só depois de validar tudo: o limite gratuito não é gasto com pedido inválido.
  if (free) await reserveFreeAccess(d, input.email, input.clientIp ?? '');
  const id = `rdt_${randomBytes(9).toString('base64url')}`;
  const token = randomBytes(24).toString('base64url');
  const t = now(d);
  const order: Order = {
    id,
    env: env(d),
    product: input.product,
    createdAt: t.toISOString(),
    updatedAt: t.toISOString(),
    status: free ? 'aguardando_informacoes' : 'aguardando_pagamento',
    access: free ? 'gratuito' : 'pago',
    // The candidate switch must be active when the explicit choice is recorded.
    // Free orders, other products/providers, and old orders never acquire a grant.
    purchaseConsent: !free && input.product === 'plano' && d.cfg.payment.provider === 'cakto' && d.cfg.meta.purchase ? recordPurchaseChoice(input.purchaseChoice, t) : undefined,
    tokenHash: sha(token),
    expectedCents: d.cfg.payment.expectedCents[input.product],
    diagnostic: { id: String(input.diagnosticId).slice(0, 80), answers: input.answers, links },
    paymentEventIds: [],
    generation: { runs: 0 },
    history: [free ? { at: t.toISOString(), status: 'aguardando_informacoes', note: 'Acesso gratuito (cobrança desligada), dentro dos limites diários.' } : { at: t.toISOString(), status: 'aguardando_pagamento' }],
  };
  await d.kv.setJSON(k.order(d, id), order, { onlyIfNew: true });
  // Contato separado da análise; nunca vai para a IA.
  await d.kv.setJSON(k.contact(d, id), { email: input.email, createdAt: order.createdAt });
  if (free) return { order, accessToken: token, checkoutUrl: null as string | null };
  if (d.createCheckout) {
    const checkoutUrl = await d.createCheckout({ orderId: id, product: input.product, amountCents: order.expectedCents, email: input.email });
    return { order, accessToken: token, checkoutUrl: checkoutUrl as string | null };
  }
  const url = new URL(checkoutBase);
  url.searchParams.set(d.cfg.payment.refParam, id);
  return { order, accessToken: token, checkoutUrl: url.toString() as string | null };
}

/* ------------------------------ pagamento ------------------------------ */

export async function handlePayment(d: Deps, ev: PaymentEvent): Promise<{ result: 'duplicado' | 'ignorado' | 'atualizado' | 'sem_mudanca'; order?: Order; released?: boolean }> {
  // Idempotência: cada evento é aplicado uma única vez. A marca só é gravada depois de aplicar,
  // para que uma falha no meio (ex.: armazenamento fora) possa ser reprocessada pela fila.
  if (await d.kv.getJSON(k.event(d, ev.eventId))) return { result: 'duplicado' };
  const mark = () => d.kv.setJSON(k.event(d, ev.eventId), { at: now(d).toISOString(), type: ev.type, orderRef: ev.orderRef }, { onlyIfNew: true });
  const existing = await getOrder(d, ev.orderRef);
  if (!existing) {
    await mark();
    return { result: 'ignorado' };
  }
  const t = now(d);
  let released = false;
  const updated = await updateOrder(d, ev.orderRef, (o) => {
    released = false;
    if (o.paymentEventIds.includes(ev.eventId)) return null;
    o.paymentEventIds.push(ev.eventId);
    if (ev.type === 'pago') {
      // Sem valor no aviso não há como conferir: trata como divergente (não libera, pede verificação).
      if (ev.amountCents === null || ev.amountCents !== o.expectedCents) {
        o.history.push({ at: t.toISOString(), status: o.status, note: `Valor divergente: recebido ${ev.amountCents ?? 'sem valor'}, esperado ${o.expectedCents}. Verificação manual.` });
        o.message = 'Pagamento recebido com valor diferente do esperado. O suporte vai verificar.';
        return o;
      }
      if (ev.txId && o.refundedTx?.includes(ev.txId)) {
        o.history.push({ at: t.toISOString(), status: o.status, note: `Aprovação da transação ${ev.txId}, já reembolsada antes: não libera.` });
        return o;
      }
      if (o.status === 'aguardando_pagamento' && !o.payment) {
        delete o.outcome;
        delete o.message;
        if (ev.txId) o.payment = {
          txId: ev.txId, at: t.toISOString(), amountCents: ev.amountCents,
          purchaseAuthorizedAtApproval: d.cfg.meta.purchase && d.cfg.payment.provider === 'cakto' &&
            o.product === 'plano' && o.access === 'pago' && o.purchaseConsent?.version === PURCHASE_CONSENT_VERSION && o.purchaseConsent.state === 'granted',
        };
        released = true;
        return setStatus(o, 'aguardando_informacoes', t, 'Pagamento confirmado pelo provedor.');
      }
      if (ev.txId && o.payment && o.payment.txId !== ev.txId) {
        o.history.push({ at: t.toISOString(), status: o.status, note: `Outra transação aprovada (${ev.txId}) para pedido já pago por ${o.payment.txId}. Verificar reembolso manual.` });
        return o;
      }
      return null;
    }
    if (ev.type === 'recusado') {
      if (o.status !== 'aguardando_pagamento' || o.payment) return null;
      o.outcome = 'recusado';
      o.message = 'O pagamento não foi aprovado e nada foi cobrado. Você pode tentar de novo.';
      o.history.push({ at: t.toISOString(), status: o.status, note: 'Pagamento recusado.' });
      return o;
    }
    if (ev.type === 'reembolsado') {
      if (ev.txId && (!o.payment || o.payment.txId !== ev.txId)) {
        // Só a compra que liberou o pedido pode encerrá-lo. Reembolso de outra transação fica registrado.
        if (!o.payment) o.refundedTx = [...(o.refundedTx ?? []), ev.txId].slice(-20);
        o.history.push({ at: t.toISOString(), status: o.status, note: `Reembolso da transação ${ev.txId}, que não liberou este pedido: pedido mantido.` });
        return o;
      }
      if (o.status === 'falha' && o.outcome === 'reembolsado') return null;
      o.outcome = 'reembolsado';
      o.message = 'Pedido reembolsado.';
      return setStatus(o, 'falha', t, 'Reembolso registrado.');
    }
    return o;
  });
  await mark();
  return updated ? { result: 'atualizado', order: updated, released } : { result: 'sem_mudanca' };
}

/* ----------------------------- consentimento opcional da compra ----------------------------- */

/** Revoke once using the existing private order token; never re-grant on an existing order. */
export async function revokeOrderPurchaseConsent(d: Deps, id: string, token: string): Promise<'denied' | 'revoked'> {
  const result = await updateOrder(d, id, (o) => {
    authorize(o, token);
    if (!o.purchaseConsent || o.purchaseConsent.state !== 'granted') return null;
    // Drop optional cookie identifiers immediately from the order.
    o.purchaseConsent = { version: PURCHASE_CONSENT_VERSION, state: 'revoked', updatedAt: now(d).toISOString() };
    return o;
  });
  if (result) return 'revoked';
  const current = await getOrder(d, id);
  if (!current) throw new OrderError('nao_encontrado', 'Pedido não encontrado.');
  authorize(current, token);
  return current.purchaseConsent?.state === 'revoked' ? 'revoked' : 'denied';
}

/** Check actual paid transaction and the latest explicit grant, never the webhook's customer data. */
export function canEmitPurchase(d: Deps, o: Order | null, txId: string | undefined): o is Order & { purchaseConsent: PurchaseConsent; payment: NonNullable<Order['payment']> } {
  return !!(d.cfg.meta.purchase && d.cfg.payment.provider === 'cakto' && txId && o &&
    o.product === 'plano' && o.access === 'pago' && o.payment?.txId === txId &&
    o.payment.amountCents === o.expectedCents && o.payment.purchaseAuthorizedAtApproval === true &&
    o.purchaseConsent?.version === PURCHASE_CONSENT_VERSION && o.purchaseConsent.state === 'granted' &&
    !o.refundedTx?.includes(txId) && o.outcome !== 'reembolsado' &&
    ['aguardando_informacoes', 'gerando', 'concluido'].includes(o.status));
}

/** Serialize current grant/refund with the start of a dispatch using the order ETag.
 * A withdrawal that wins this CAS suppresses dispatch. A second read immediately
 * before network I/O checks changes after the claim. An already in-flight HTTP
 * request cannot be recalled by a later revocation.
 */
export async function claimPurchaseDispatch(d: Deps, id: string, txId: string | undefined) {
  const updated = await updateOrder(d, id, (o) => {
    if (!canEmitPurchase(d, o, txId)) return null;
    o.purchaseDispatchCheckedAt = now(d).toISOString();
    return o;
  });
  if (!updated) return null;
  const current = await getOrder(d, id);
  return canEmitPurchase(d, current, txId) ? current : null;
}

/* ------------------------------ aprofundamento ------------------------------ */

function sanitizeDeepening(a: Answers): Answers {
  const out: Answers = {};
  for (const [key, v] of Object.entries(a ?? {})) {
    if (!/^b_[a-z_]{2,40}$/.test(key)) continue;
    if (typeof v === 'string') out[key] = v.slice(0, 600);
    else if (Array.isArray(v)) out[key] = v.filter((x) => typeof x === 'string').slice(0, 10).map((x) => x.slice(0, 40));
  }
  return out;
}

export async function submitDeepening(d: Deps, id: string, token: string, deepening: Answers, metrics?: MetricsInput) {
  const o = await getOrder(d, id);
  if (!o) throw new OrderError('nao_encontrado', 'Pedido não encontrado.');
  authorize(o, token);
  if (o.product !== 'plano') throw new OrderError('estado_invalido', 'Este produto não usa aprofundamento automático.');
  const clean = sanitizeDeepening(deepening);
  if (JSON.stringify({ clean, metrics }).length > MAX_PAYLOAD) throw new OrderError('dados_invalidos', 'Informações grandes demais.');
  const t = now(d);
  const updated = await updateOrder(d, id, (x) => {
    if (x.status !== 'aguardando_informacoes') return null;
    x.deepening = clean;
    x.metrics = metrics;
    return setStatus(x, 'gerando', t, 'Informações recebidas.');
  });
  if (!updated) throw new OrderError('estado_invalido', o.status === 'aguardando_pagamento' ? 'Aguardando confirmação do pagamento.' : 'As informações já foram recebidas.');
  return updated;
}

/* ------------------------------ geração ------------------------------ */

/**
 * Gera o plano de forma idempotente: só uma execução por vez (trava com prazo),
 * no máximo MAX_GENERATION_RUNS execuções, e "concluído" só depois de o PDF
 * existir e o plano passar na validação.
 */
export async function runGeneration(d: Deps, id: string): Promise<Order | null> {
  const t = now(d);
  const locked = await updateOrder(d, id, (o) => {
    if (o.status !== 'gerando') return null;
    if (o.generation.lockUntil && Date.parse(o.generation.lockUntil) > t.getTime()) return null;
    if (o.generation.runs >= MAX_GENERATION_RUNS) {
      o.message = `Não conseguimos gerar o plano após ${MAX_GENERATION_RUNS} tentativas. O pedido segue registrado e o suporte foi acionado; nenhuma cobrança adicional será feita.`;
      return setStatus(o, 'falha', t, 'Limite de tentativas.');
    }
    o.generation.runs += 1;
    o.generation.lockUntil = new Date(t.getTime() + LOCK_MS).toISOString();
    return o;
  });
  if (!locked || locked.status !== 'gerando') return locked;

  try {
    const answers: Answers = { ...locked.diagnostic.answers, ...(locked.deepening ?? {}) };
    const dx = buildDiagnostic({ id: locked.diagnostic.id, environment: locked.env, answers, metrics: locked.metrics, links: locked.diagnostic.links, hasDeepening: !!locked.deepening && Object.keys(locked.deepening).length > 0, createdAt: locked.createdAt });
    const input = buildModelInput(dx, answers);
    const ai = await d.generate(input);
    let plan: PlanOutput;
    let mode: 'ia' | 'deterministico' = 'ia';
    let warnings: string[] = [];
    if (ai.ok) {
      plan = ai.plan;
      warnings = ai.warnings;
    } else if (d.cfg.allowDeterministicFallback) {
      plan = input.draft;
      mode = 'deterministico';
      warnings = [`IA indisponível (${ai.reason}); entregue versão por regras do sistema.`];
    } else {
      throw new Error(`Geração com IA falhou: ${ai.reason} — ${ai.detail}`.slice(0, 500));
    }
    const check = validatePlan(plan, input);
    if (!check.ok) throw new Error(`Plano reprovado na validação final: ${check.errors.slice(0, 3).join(' | ')}`);
    const doc = buildPlanDocument(plan, {
      businessLabel: businessLabel(answers),
      generatedAt: now(d).toISOString(),
      period: dx.record.metrics.period,
      versions: { report: VERSIONS.report, scoring: VERSIONS.scoring, prompt: VERSIONS.prompt, questionnaire: VERSIONS.questionnaire },
      generation: { mode, model: mode === 'ia' ? d.cfg.openai.model : undefined },
      environment: locked.env,
      sampleLabel: locked.env === 'test' ? 'AMBIENTE DE TESTE' : undefined,
      supportContact: d.cfg.supportContact ?? undefined,
    });
    const pdf = await d.renderPdf(doc);
    if (!pdf || pdf.byteLength < 1000 || Buffer.from(pdf.subarray(0, 5)).toString() !== '%PDF-') throw new Error('PDF inválido.');
    await d.kv.setBytes(k.pdf(d, id), pdf);
    await d.kv.setJSON(`${k.order(d, id)}/plan`, plan);
    return await updateOrder(d, id, (o) => {
      o.pdfKey = k.pdf(d, id);
      o.generation = { ...o.generation, lockUntil: undefined, mode, model: mode === 'ia' ? d.cfg.openai.model : undefined, promptVersion: VERSIONS.prompt, warnings, lastError: undefined };
      o.message = undefined;
      return setStatus(o, 'concluido', now(d), mode === 'ia' ? 'Plano gerado e validado.' : 'Plano gerado por regras (fallback autorizado).');
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return updateOrder(d, id, (o) => {
      o.generation.lockUntil = undefined;
      o.generation.lastError = msg.slice(0, 500);
      if (o.generation.runs >= MAX_GENERATION_RUNS) {
        o.message = 'Não conseguimos gerar o plano com a qualidade exigida. O pedido segue registrado e o suporte foi acionado; nenhuma cobrança adicional será feita.';
        return setStatus(o, 'falha', now(d), 'Falha na geração.');
      }
      o.message = 'Houve um problema na geração; vamos tentar novamente automaticamente.';
      return o;
    });
  }
}

/** Uma geração parada (sem trava ativa) pode ser retomada — recuperação da entrega. */
export function needsRetry(o: Order, at: Date): boolean {
  return o.status === 'gerando' && o.generation.runs < MAX_GENERATION_RUNS && (!o.generation.lockUntil || Date.parse(o.generation.lockUntil) <= at.getTime());
}

/* ------------------------------ download ------------------------------ */

export function signDownload(secret: string, id: string, exp: number) {
  return createHmac('sha256', secret).update(`${id}.${exp}`).digest('base64url');
}
export function verifyDownload(secret: string, id: string, exp: number, sig: string, at: Date) {
  if (!secret || !Number.isFinite(exp) || exp < at.getTime() / 1000) return false;
  const a = Buffer.from(signDownload(secret, id, exp));
  const b = Buffer.from(sig ?? '');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function statusView(d: Deps, o: Order) {
  // Expose only a monotonically increasing refusal count, never transaction IDs.
  // A retry uses the same callback/order, but each new explicit refusal grants
  // at most one additional checkout opening in the browser.
  const refusals = o.history.filter((h) => h.note === 'Pagamento recusado.').length;
  const view: { status: OrderStatus; message?: string; downloadUrl?: string; outcome?: Order['outcome']; refusals: number; purchaseConsent?: PurchaseConsent['state'] } = { status: o.status, message: o.message, outcome: o.outcome, refusals, purchaseConsent: o.purchaseConsent?.state };
  if (o.status === 'concluido' && o.pdfKey) {
    const exp = Math.floor(now(d).getTime() / 1000) + 24 * 3600;
    view.downloadUrl = `/.netlify/functions/download?id=${encodeURIComponent(o.id)}&exp=${exp}&sig=${signDownload(d.cfg.downloadSecret, o.id, exp)}`;
  }
  return view;
}

export async function getPdf(d: Deps, o: Order) {
  return o.pdfKey ? d.kv.getBytes(o.pdfKey) : null;
}
