import { browserPayload, parseBrowserEvent, sendCapi } from './_lib/capi';
import { loadConfig } from './_lib/config';
import { ipKey, takeDaily, today } from './_lib/limits';
import { blobsKV } from './_lib/store';

/** Teto de eventos por conexão por dia (Origin não é autenticação). */
export const EVENTS_PER_IP_DAY = 150;

/**
 * Eventos do site para a API de Conversões (PageView etc.; Lead e Purchase NÃO), só com consentimento
 * (o navegador não chama sem ele). Mesmo event_id do pixel: a Meta deduplica.
 * Purchase NÃO passa por aqui. Sem token configurado, responde 204 e não envia nada.
 */
export default async (req: Request) => {
  if (req.method !== 'POST') return new Response(null, { status: 405 });
  let cfg;
  try {
    cfg = loadConfig();
  } catch {
    return new Response(null, { status: 204 });
  }
  if (cfg.mode === 'demo' || !cfg.meta.token || !cfg.meta.pixelId) return new Response(null, { status: 204 });
  const origin = new URL(cfg.publicBaseUrl).origin;
  if (req.headers.get('origin') !== origin) return new Response(null, { status: 403 });
  const text = await req.text();
  if (text.length > 4000) return new Response(null, { status: 413 });
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return new Response(null, { status: 400 });
  }
  const ev = parseBrowserEvent(raw, origin);
  if (!ev) return new Response(null, { status: 400 });
  const ip = req.headers.get('x-nf-client-connection-ip');
  try {
    const kv = await blobsKV('relatorio-do-trafego');
    const day = today(new Date());
    if (!(await takeDaily(kv, `${cfg.mode}/limites/${day}/capi/ip/${ipKey(cfg.internalSecret, ip)}`, EVENTS_PER_IP_DAY))) return new Response(null, { status: 429 });
  } catch {
    return new Response(null, { status: 204 });
  }
  await sendCapi(fetch, cfg.meta, browserPayload(ev, ip, req.headers.get('user-agent'), Math.floor(Date.now() / 1000), cfg.meta.testEventCode || undefined));
  return new Response(null, { status: 204 });
};
