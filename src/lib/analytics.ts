import { API_BASE, APP_ENV, IS_DEMO } from '../config/env';
import type { Answers } from '../domain/types';
import { api } from './api';
import { loadQuiz } from './storage';
import { getConsent, metaCookies, onConsentChange, pixelEvent } from './metaPixel';

/**
 * Instrumentação sem dados sensíveis: só nomes de eventos e propriedades da
 * lista abaixo. Respostas, textos livres e contatos nunca são enviados.
 * Demo/test: eventos ficam no navegador (rdt:events:v1). Produção: enviados à função "events".
 */
export const EVENTS = [
  'diagnostico_inicio',
  'tela_vista',
  'diagnostico_concluido',
  'resultado_visto',
  'oferta_clique',
  'checkout_inicio',
  'pagamento_confirmado',
  'aprofundamento_concluido',
  'geracao_concluida',
  'geracao_falha',
  'download',
  'avaliacao_utilidade',
  'interesse_especialista',
] as const;
export type EventName = (typeof EVENTS)[number];

const ALLOWED_PROPS = ['screen_id', 'screen_index', 'plan', 'duration_s', 'clarity', 'specificity', 'mode', 'source'] as const;
type Props = Partial<Record<(typeof ALLOWED_PROPS)[number], string | number>>;
const KEY = 'rdt:events:v1';

const PRICE: Record<string, number> = { plano: 67.9, especialista: 197 };
const PRODUCT_NAME: Record<string, string> = { plano: 'Plano de Ação do Tráfego', especialista: 'Diagnóstico com Especialista' };

/** Espelho no pixel da Meta (só com consentimento). Sem respostas nem dados pessoais. */
function mirrorToPixel(name: EventName, props: Props) {
  const plan = String(props.plan ?? '');
  const product = PRICE[plan] ? { value: PRICE[plan], currency: 'BRL' as const, content_name: PRODUCT_NAME[plan] } : {};
  if (name === 'diagnostico_inicio') pixelEvent('DiagnosticoIniciado');
  else if (name === 'resultado_visto') pixelEvent('ViewContent', { content_name: 'Resultado gratuito' });
  else if (name === 'oferta_clique' && PRICE[plan]) pixelEvent('AddToCart', product);
  else if (name === 'oferta_clique' && plan === 'consultoria') pixelEvent('Contact', { content_name: 'Consultoria' });
  // InitiateCheckout e Purchase saem do checkout da Cakto (pixel + API de Conversões configurados lá).
  else if (name === 'interesse_especialista') pixelEvent('InteresseEspecialista');
}

export function track(name: EventName, props: Props = {}) {
  const clean: Props = {};
  for (const k of ALLOWED_PROPS) if (props[k] !== undefined) clean[k] = props[k];
  mirrorToPixel(name, clean);
  const event = { name, props: clean, env: APP_ENV, at: new Date().toISOString() };
  if (APP_ENV === 'production') {
    try {
      navigator.sendBeacon?.(`${API_BASE}/events`, JSON.stringify(event));
    } catch {
      /* ignorado */
    }
    return;
  }
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown[];
    list.push(event);
    localStorage.setItem(KEY, JSON.stringify(list.slice(-300)));
  } catch {
    /* armazenamento indisponível */
  }
}

/* ------------------------------ Lead: diagnóstico concluído ------------------------------ */

/**
 * O Lead nasce no servidor (função diagnostic-complete), nunca só no navegador:
 * o servidor confere o diagnóstico completo, registra a sessão uma vez e, com consentimento,
 * manda o Lead à API de Conversões e devolve o id para o pixel usar o mesmo (uma vez).
 * Se o registro falhar, a experiência segue normal e nenhum Lead sai.
 */
const REG_KEY = 'rdt:diagnosticos:v2';
type RegState = Record<string, { reg?: boolean; lead?: boolean }>;

function readState(): RegState {
  try {
    return JSON.parse(localStorage.getItem(REG_KEY) ?? '{}') as RegState;
  } catch {
    return {};
  }
}
function writeState(s: RegState) {
  try {
    const keys = Object.keys(s).slice(-50);
    localStorage.setItem(REG_KEY, JSON.stringify(Object.fromEntries(keys.map((k) => [k, s[k]]))));
  } catch {
    /* armazenamento indisponível */
  }
}

/** Sincroniza o registro e, se houver consentimento, o Lead. Nunca lança erro. */
const inflight = new Set<string>();

export async function syncDiagnosis(sessionId: string, answers?: Answers): Promise<void> {
  if (IS_DEMO || inflight.has(sessionId)) return;
  inflight.add(sessionId);
  try {
    await syncOnce(sessionId, answers);
  } finally {
    inflight.delete(sessionId);
  }
}

async function syncOnce(sessionId: string, answers?: Answers): Promise<void> {
  const state = readState();
  const st = state[sessionId] ?? {};
  const consent = getConsent();
  if (st.lead || (st.reg && consent !== 'granted')) return;
  try {
    const r = await api.registerDiagnostic({ sessionId, answers: st.reg ? undefined : answers, consent, ...metaCookies() });
    st.reg = true;
    if (r.pixel) pixelEvent('Lead', { content_name: 'Diagnóstico gratuito' }, r.leadEventId, { serverSent: true });
    if (consent === 'granted') st.lead = true;
    writeState({ ...readState(), [sessionId]: st });
  } catch {
    /* tracking não bloqueia o diagnóstico */
  }
}

/** Primeira conclusão desta sessão neste navegador: métrica interna e registro no servidor. */
export function diagnosisCompleted(sessionId: string, durationS: number, answers: Answers): boolean {
  const state = readState();
  if (state[sessionId]) return false;
  writeState({ ...state, [sessionId]: {} });
  track('diagnostico_concluido', { duration_s: durationS });
  void syncDiagnosis(sessionId, answers);
  return true;
}

onConsentChange((c) => {
  if (c !== 'granted') return;
  const q = loadQuiz();
  if (q?.completedAt) void syncDiagnosis(q.sessionId, q.answers);
});

export function localEvents(): { name: EventName; props: Props; env: string; at: string }[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]');
  } catch {
    return [];
  }
}
