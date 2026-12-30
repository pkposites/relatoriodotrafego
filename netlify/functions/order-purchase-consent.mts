import { guard, handleError, json } from './_lib/http';
import { revokeOrderPurchaseConsent, OrderError } from './_lib/orders';
import { runtimeDeps } from './_lib/runtime';

/** POST: revoke optional measurement using the existing order bearer token.
 * This endpoint cannot create a grant, modify the payment, or expose order data.
 */
export default async (req: Request) => {
  const off = guard();
  if (off) return off;
  if (req.method !== 'POST') return json(405, { error: 'Método não permitido.' });
  try {
    const body = await req.json();
    if (body.action !== 'revoke' || typeof body.id !== 'string' || !/^rdt_[A-Za-z0-9_-]{6,40}$/.test(body.id) ||
      typeof body.token !== 'string' || body.token.length > 100 || !body.token) throw new OrderError('dados_invalidos', 'Solicitação inválida.');
    const d = await runtimeDeps();
    return json(200, { purchaseConsent: await revokeOrderPurchaseConsent(d, body.id, body.token) });
  } catch (e) {
    return handleError(e);
  }
};
