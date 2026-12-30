import { createHash } from 'node:crypto';
import type { KV } from './store';

/** Contador diário com escrita condicional. Devolve false quando o limite do dia já foi atingido. */
export async function takeDaily(kv: KV, key: string, limit: number): Promise<boolean> {
  for (let i = 0; i < 6; i++) {
    const cur = await kv.getJSON<{ count: number }>(key);
    const count = cur?.value.count ?? 0;
    if (count >= limit) return false;
    const ok = cur ? await kv.setJSON(key, { count: count + 1 }, { ifMatch: cur.etag }) : await kv.setJSON(key, { count: 1 }, { onlyIfNew: true });
    if (ok) return true;
  }
  return false;
}

/** Hash do IP com o segredo interno: nunca guarda o IP em si. */
export const ipKey = (secret: string, ip: string | null) => createHash('sha256').update(`${secret}:ip:${ip || 'desconhecido'}`).digest('hex').slice(0, 32);
export const today = (d: Date) => d.toISOString().slice(0, 10);
