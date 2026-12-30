import { reconcileCakto } from './_lib/caktoInbox';
import { loadConfig } from './_lib/config';
import { runtimeDeps } from './_lib/runtime';

/** A cada 5 minutos: reaplica avisos da Cakto que ficaram pendentes e reenvia Purchase pendente. */
export default async () => {
  let cfg;
  try {
    cfg = loadConfig();
  } catch {
    return;
  }
  if (cfg.mode === 'demo' || cfg.payment.provider !== 'cakto') return;
  const counts = await reconcileCakto(await runtimeDeps(cfg), fetch);
  console.log('[fila-cakto]', JSON.stringify(counts));
};

export const config = { schedule: '*/5 * * * *' };
