import { isComplete } from '../../../src/domain/questionnaire';
import type { Answers } from '../../../src/domain/types';
import { leadPayload, sendCapi, type Fetch } from './capi';
import { ipKey, takeDaily, today } from './limits';
import type { Deps } from './orders';

/**
 * Registro do diagnóstico concluído no servidor. É a ÚNICA origem do Lead:
 * - só registra diagnóstico completo (as respostas são conferidas e não ficam guardadas);
 * - um registro por sessão, com id determinístico lead_<sessão> e marca persistente de envio;
 * - Lead só com consentimento, uma vez: o servidor manda à API de Conversões e devolve ao
 *   navegador o id para o pixel usar o mesmo (a Meta deduplica);
 * - limites por conexão e por dia contra registros em massa.
 */

export const SESSION_ID = /^dx-[a-z0-9]{4,16}-[a-z0-9]{4,12}$/;
export const leadEventId = (sessionId: string) => `lead_${sessionId}`;

export interface DiagnosticRecord {
  sessionId: string;
  registeredAt: string;
  consentAt?: string;
  leadClaimedAt?: string;
  leadSentAt?: string;
  leadServer?: 'enviado' | 'sem_token' | 'falhou';
}

export interface RegisterInput {
  sessionId: string;
  answers?: Answers;
  consent: 'granted' | 'denied' | null;
  fbp?: string;
  fbc?: string;
  ip: string | null;
  userAgent: string | null;
}

export class DiagnosticError extends Error {
  constructor(public code: 'invalido' | 'limite', message: string) {
    super(message);
  }
}

const env = (d: Deps) => (d.cfg.mode === 'production' ? 'production' : 'test');
const now = (d: Deps) => (d.now ? d.now() : new Date());
const key = (d: Deps, id: string) => `${env(d)}/diagnosticos/${id}`;

export const LIMITS = { perIpDay: 10, totalDay: 1000 };

export async function registerDiagnostic(d: Deps, input: RegisterInput, f: Fetch): Promise<{ registered: boolean; first: boolean; leadEventId: string; pixel: boolean }> {
  if (!SESSION_ID.test(input.sessionId ?? '')) throw new DiagnosticError('invalido', 'Sessão inválida.');
  const t = now(d);
  const k = key(d, input.sessionId);
  let cur = await d.kv.getJSON<DiagnosticRecord>(k);
  let first = false;
  if (!cur) {
    // Novo registro: só com o diagnóstico completo e dentro dos limites do dia.
    if (!input.answers || typeof input.answers !== 'object' || JSON.stringify(input.answers).length > 20000 || !isComplete(input.answers)) {
      throw new DiagnosticError('invalido', 'Diagnóstico incompleto.');
    }
    const day = today(t);
    if (!(await takeDaily(d.kv, `${env(d)}/limites/${day}/diagnostico/ip/${ipKey(d.cfg.internalSecret, input.ip)}`, LIMITS.perIpDay))) throw new DiagnosticError('limite', 'Limite diário desta conexão.');
    if (!(await takeDaily(d.kv, `${env(d)}/limites/${day}/diagnostico/total`, LIMITS.totalDay))) throw new DiagnosticError('limite', 'Limite diário de registros.');
    first = await d.kv.setJSON(k, { sessionId: input.sessionId, registeredAt: t.toISOString() } satisfies DiagnosticRecord, { onlyIfNew: true });
    cur = await d.kv.getJSON<DiagnosticRecord>(k);
    if (!cur) throw new Error('Falha ao registrar o diagnóstico.');
  }
  const id = leadEventId(input.sessionId);
  if (input.consent !== 'granted' || cur.value.leadClaimedAt) return { registered: true, first, leadEventId: id, pixel: false };

  // Reserva o Lead antes de mandar: duas chamadas ao mesmo tempo não mandam duas vezes.
  const claimed = await d.kv.setJSON(k, { ...cur.value, consentAt: t.toISOString(), leadClaimedAt: t.toISOString() } satisfies DiagnosticRecord, { ifMatch: cur.etag });
  if (!claimed) return { registered: true, first, leadEventId: id, pixel: false };
  const sent = await sendCapi(f, d.cfg.meta, leadPayload(id, `${d.cfg.publicBaseUrl}/diagnostico`, input.ip, input.userAgent, input.fbp, input.fbc, Math.floor(t.getTime() / 1000), d.cfg.meta.testEventCode || undefined));
  const after = await d.kv.getJSON<DiagnosticRecord>(k);
  if (after) {
    await d.kv.setJSON(k, { ...after.value, leadSentAt: t.toISOString(), leadServer: !d.cfg.meta.token || !d.cfg.meta.pixelId ? 'sem_token' : sent ? 'enviado' : 'falhou' } satisfies DiagnosticRecord, { ifMatch: after.etag });
  }
  // O pixel do navegador usa o mesmo id, uma vez, mesmo se a API de Conversões falhar.
  return { registered: true, first, leadEventId: id, pixel: true };
}
