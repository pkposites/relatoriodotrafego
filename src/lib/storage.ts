import type { Answers, LinkEvidence, MetricsInput } from '../domain/types';

/**
 * Persistência local (demo e progresso do quiz). Tolerante a falhas:
 * o app funciona sem armazenamento disponível. v3 = questionário fase A 3.0.
 */
const QUIZ_KEY = 'rdt:quiz:v3';
const ORDERS_KEY = 'rdt:orders:v1';
const CONSULT_KEY = 'rdt:consultoria:v1';

export interface QuizState {
  sessionId: string;
  answers: Answers;
  screen: number;
  startedAt: string;
  completedAt?: string;
}

/** Pedido no navegador. Em demo, simula todo o ciclo localmente; em produção guarda só id e token de acesso. */
export interface LocalOrder {
  id: string;
  accessToken?: string;
  access?: 'pago' | 'gratuito';
  checkoutUrl?: string;
  checkoutOpenedAt?: string;
  checkoutAttemptRevision?: number;
  purchaseConsent?: 'granted' | 'denied' | 'revoked';
  purchaseRevocationPending?: boolean;
  product: 'plano' | 'especialista';
  environment: 'demo' | 'test' | 'production';
  diagnosticId: string;
  answers: Answers;
  deepening?: Answers;
  metrics?: MetricsInput;
  links?: LinkEvidence[];
  status: 'aguardando_pagamento' | 'aguardando_informacoes' | 'gerando' | 'concluido' | 'falha';
  createdAt: string;
  feedback?: { clarity?: string; specificity?: string };
}

function read<T>(k: string): T | undefined {
  try {
    const raw = localStorage.getItem(k);
    return raw ? (JSON.parse(raw) as T) : undefined;
  } catch {
    return undefined;
  }
}
function write(k: string, v: unknown) {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* ignorado */
  }
}
function remove(k: string) {
  try {
    localStorage.removeItem(k);
  } catch {
    /* ignorado */
  }
}

export const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export const newQuiz = (): QuizState => ({ sessionId: newId('dx'), answers: {}, screen: 0, startedAt: new Date().toISOString() });
export const loadQuiz = (): QuizState | undefined => {
  const q = read<QuizState>(QUIZ_KEY);
  return q && typeof q === 'object' && q.answers ? q : undefined;
};
export const saveQuiz = (q: QuizState) => write(QUIZ_KEY, q);
export const clearQuiz = () => remove(QUIZ_KEY);

export const loadOrders = (): LocalOrder[] => {
  const stored = read<LocalOrder[]>(ORDERS_KEY);
  return Array.isArray(stored) ? stored : [];
};
export const getOrder = (id: string) => loadOrders().find((o) => o.id === id);
export function saveOrder(o: LocalOrder) {
  const old = getOrder(o.id);
  const list = loadOrders().filter((x) => x.id !== o.id);
  // A stale tab polling status must not erase a checkout attempt already opened
  // in another tab. Retain the most recent refusal revision across status writes.
  const keepAttempt = old?.checkoutOpenedAt && (old.checkoutAttemptRevision ?? 0) >= (o.checkoutAttemptRevision ?? -1);
  const attempted = keepAttempt ? { ...o, checkoutOpenedAt: old.checkoutOpenedAt, checkoutAttemptRevision: old.checkoutAttemptRevision ?? 0 } : o;
  // Stale tabs/status polling cannot undo a confirmed or pending withdrawal.
  const consent = old?.purchaseConsent === 'revoked' ? 'revoked' : o.purchaseConsent ?? old?.purchaseConsent;
  const revocationPending = consent === 'granted' && !!(old?.purchaseRevocationPending || o.purchaseRevocationPending);
  const nextOrder = { ...attempted, purchaseConsent: consent, purchaseRevocationPending: revocationPending };
  const next = [nextOrder, ...list];
  // Never silently drop a paid order's private access token when new orders arrive.
  const protectedOrders = next.filter((x) => x.environment !== 'demo' && !!x.accessToken && x.access !== 'gratuito');
  const otherOrders = next.filter((x) => !protectedOrders.includes(x)).slice(0, 20);
  write(ORDERS_KEY, [...protectedOrders, ...otherOrders]);
  const persisted = getOrder(o.id);
  return !!persisted && persisted.accessToken === o.accessToken && persisted.checkoutUrl === o.checkoutUrl && persisted.checkoutAttemptRevision === nextOrder.checkoutAttemptRevision && persisted.purchaseConsent === nextOrder.purchaseConsent && persisted.purchaseRevocationPending === nextOrder.purchaseRevocationPending;
}

export interface ConsultingRequest {
  id: string;
  createdAt: string;
  diagnosticId?: string;
  /** Dados de contato: separados do diagnóstico e nunca enviados à IA. */
  contact: { name: string; company: string; channel: 'whatsapp' | 'email' | 'ligacao'; phone?: string; email?: string };
  budget: string;
  difficulty: string;
  message?: string;
  marketingOptIn: boolean;
}
export const loadConsulting = (): ConsultingRequest[] => read<ConsultingRequest[]>(CONSULT_KEY) ?? [];
export const saveConsulting = (r: ConsultingRequest) => write(CONSULT_KEY, [r, ...loadConsulting()].slice(0, 20));

export function clearAllLocal() {
  [QUIZ_KEY, ORDERS_KEY, CONSULT_KEY, 'rdt:events:v1', 'rdt:quiz:v1', 'rdt:quiz:v2', 'rdt:local-leads:v1', 'rdt:local-leads:v2'].forEach(remove);
}
