import { createHash } from 'node:crypto';
import type { ServerConfig } from './config';
import type { CaktoOrderSlim } from './cakto';

/** API de Conversões da Meta pelo servidor da Netlify. Sem nome, e-mail ou telefone. */

/** Eventos que o navegador pode mandar. Lead NÃO está aqui: só sai do registro do diagnóstico no servidor. Purchase também não. */
export const SITE_EVENTS = ['PageView', 'ViewContent', 'AddToCart', 'Contact', 'DiagnosticoIniciado', 'InteresseEspecialista'] as const;

export interface BrowserEvent {
  event_name: string;
  event_id: string;
  event_source_url: string;
  custom_data: { value?: number; currency?: string; content_name?: string };
  fbp?: string;
  fbc?: string;
}

/** Valida o que veio do navegador. Recusa nomes fora da lista (Purchase incluído), origem estranha e campos extras. */
export function parseBrowserEvent(raw: unknown, allowedOrigin: string): BrowserEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const name = String(r.event_name ?? '');
  if (!(SITE_EVENTS as readonly string[]).includes(name)) return null;
  const id = String(r.event_id ?? '');
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) return null;
  let url: URL;
  try {
    url = new URL(String(r.event_source_url ?? ''));
  } catch {
    return null;
  }
  if (!allowedOrigin || url.origin !== allowedOrigin) return null;
  const cd = (r.custom_data ?? {}) as Record<string, unknown>;
  const custom: BrowserEvent['custom_data'] = {};
  if (typeof cd.value === 'number' && cd.value >= 0 && cd.value < 10000) custom.value = cd.value;
  if (cd.currency === 'BRL') custom.currency = 'BRL';
  if (typeof cd.content_name === 'string') custom.content_name = cd.content_name.slice(0, 80);
  const cookie = (v: unknown) => (typeof v === 'string' && v.startsWith('fb.') && v.length < 200 ? v : undefined);
  return { event_name: name, event_id: id, event_source_url: `${url.origin}${url.pathname}`, custom_data: custom, fbp: cookie(r.fbp), fbc: cookie(r.fbc) };
}

export function browserPayload(ev: BrowserEvent, ip: string | null, userAgent: string | null, nowS: number, testCode?: string) {
  const user_data: Record<string, string> = {};
  if (ip) user_data.client_ip_address = ip;
  if (userAgent) user_data.client_user_agent = userAgent.slice(0, 400);
  if (ev.fbp) user_data.fbp = ev.fbp;
  if (ev.fbc) user_data.fbc = ev.fbc;
  return {
    data: [{ event_name: ev.event_name, event_time: nowS, event_id: ev.event_id, action_source: 'website', event_source_url: ev.event_source_url, user_data, custom_data: ev.custom_data }],
    ...(testCode ? { test_event_code: testCode } : {}),
  };
}

/** Lead do servidor, gerado só pelo registro do diagnóstico concluído. */
export function leadPayload(eventId: string, sourceUrl: string, ip: string | null, userAgent: string | null, fbp: string | undefined, fbc: string | undefined, nowS: number, testCode?: string) {
  const user_data: Record<string, string> = {};
  if (ip) user_data.client_ip_address = ip;
  if (userAgent) user_data.client_user_agent = userAgent.slice(0, 400);
  if (fbp) user_data.fbp = fbp;
  if (fbc) user_data.fbc = fbc;
  return {
    data: [{ event_name: 'Lead', event_time: nowS, event_id: eventId, action_source: 'website', event_source_url: sourceUrl, user_data, custom_data: { content_name: 'Diagnóstico gratuito' } }],
    ...(testCode ? { test_event_code: testCode } : {}),
  };
}

/** Purchase do servidor: só depois do pedido liberado com valor conferido. id purchase_<pedido Cakto>, valor do pedido. */
export function purchasePayload(o: CaktoOrderSlim, valueCents: number, nowS: number, testCode?: string) {
  const user_data: Record<string, string | string[]> = { external_id: [createHash('sha256').update(o.id).digest('hex')] };
  if (o.fbp) user_data.fbp = o.fbp;
  if (o.fbc) user_data.fbc = o.fbc;
  const paid = o.paidAt ? Math.floor(Date.parse(o.paidAt) / 1000) : nowS;
  return {
    data: [
      {
        event_name: 'Purchase',
        event_time: Number.isFinite(paid) && paid <= nowS && paid > nowS - 7 * 86400 ? paid : nowS,
        event_id: `purchase_${o.id}`,
        action_source: 'website',
        ...(o.checkoutUrl ? { event_source_url: o.checkoutUrl } : {}),
        user_data,
        custom_data: { currency: 'BRL', value: valueCents / 100, content_name: 'Plano de Ação do Tráfego', order_id: o.id },
      },
    ],
    ...(testCode ? { test_event_code: testCode } : {}),
  };
}

export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number }>;

/** Envia à Meta. Sem pixel ou token configurado, não envia (devolve false). Nunca registra o token. */
export async function sendCapi(f: Fetch, meta: ServerConfig['meta'], payload: unknown): Promise<boolean> {
  if (!meta.pixelId || !meta.token) return false;
  const url = `https://graph.facebook.com/${meta.apiVersion}/${encodeURIComponent(meta.pixelId)}/events?access_token=${encodeURIComponent(meta.token)}`;
  try {
    const r = await f(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    if (!r.ok) console.error('[capi]', r.status);
    return r.ok;
  } catch {
    console.error('[capi] falha de rede');
    return false;
  }
}
