import { DiagnosticError, registerDiagnostic } from './_lib/diagnostics';
import { guard, json } from './_lib/http';
import { runtimeDeps } from './_lib/runtime';

/** Diagnóstico concluído: registra no servidor e, com consentimento, gera o único Lead. */
export default async (req: Request) => {
  const off = guard();
  if (off) return off;
  if (req.method !== 'POST') return json(405, { error: 'Método não permitido.' });
  const text = await req.text();
  if (text.length > 30000) return json(413, { error: 'Grande demais.' });
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text);
  } catch {
    return json(400, { error: 'Corpo inválido.' });
  }
  const cookie = (v: unknown) => (typeof v === 'string' && v.startsWith('fb.') && v.length < 200 ? v : undefined);
  try {
    const d = await runtimeDeps();
    const r = await registerDiagnostic(
      d,
      {
        sessionId: String(body.sessionId ?? ''),
        answers: body.answers && typeof body.answers === 'object' ? (body.answers as never) : undefined,
        consent: body.consent === 'granted' ? 'granted' : body.consent === 'denied' ? 'denied' : null,
        fbp: cookie(body.fbp),
        fbc: cookie(body.fbc),
        ip: req.headers.get('x-nf-client-connection-ip'),
        userAgent: req.headers.get('user-agent'),
      },
      fetch,
    );
    return json(200, r);
  } catch (e) {
    if (e instanceof DiagnosticError) return json(e.code === 'limite' ? 429 : 400, { error: e.message });
    console.error('[diagnostico]', e instanceof Error ? e.message : 'erro');
    return json(500, { error: 'Falha ao registrar.' });
  }
};
