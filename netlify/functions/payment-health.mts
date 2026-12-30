import { timingSafeEqual } from 'node:crypto';
import { inboxPrefix, type InboxEntry } from './_lib/caktoInbox';
import { guard, json } from './_lib/http';
import { runtimeDeps } from './_lib/runtime';

/** Monitor da fila da Cakto: só contagens, sem ids nem dados. Exige Authorization: Bearer <INTERNAL_TASK_SECRET>. */
export default async (req: Request) => {
  const off = guard();
  if (off) return off;
  const d = await runtimeDeps();
  const got = Buffer.from((req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, ''));
  const want = Buffer.from(d.cfg.internalSecret);
  if (!want.length || got.length !== want.length || !timingSafeEqual(got, want)) return json(401, { error: 'Não autorizado.' });
  const counts = { total: 0, pendentes: 0, desistiu: 0, purchaseEnviado: 0, purchasePendente: 0 };
  for (const k of await d.kv.list(inboxPrefix(d))) {
    const v = (await d.kv.getJSON<InboxEntry>(k))?.value;
    if (!v) continue;
    counts.total += 1;
    if (v.status === 'pendente') counts.pendentes += 1;
    if (v.status === 'desistiu' || v.purchase === 'desistiu') counts.desistiu += 1;
    if (v.purchase === 'enviado') counts.purchaseEnviado += 1;
    if (v.purchase === 'pendente' || v.purchase === 'enviando') counts.purchasePendente += 1;
  }
  return json(200, { ok: counts.pendentes === 0 && counts.desistiu === 0, modo: d.cfg.mode, purchasePeloServidor: d.cfg.meta.purchase, ...counts });
};
