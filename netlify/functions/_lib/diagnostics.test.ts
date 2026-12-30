/** Lead nasce só no registro do diagnóstico concluído no servidor: casos positivos e negativos. */
import { describe, expect, it } from 'vitest';
import { PROFILES } from '../../../src/domain/profiles';
import { loadConfig } from './config';
import { DiagnosticError, LIMITS, registerDiagnostic, type DiagnosticRecord } from './diagnostics';
import type { Deps } from './orders';
import { MemoryKV } from './store';

const ENV = {
  APP_MODE: 'test', PUBLIC_BASE_URL: 'https://diagnostico.relatoriorda.com.br', OPENAI_API_KEY: 'sk-teste', OPENAI_MODEL: 'modelo-teste',
  DOWNLOAD_SIGNING_SECRET: 'segredo-download', INTERNAL_TASK_SECRET: 'segredo-interno', PAYWALL: 'off',
  META_PIXEL_ID: '2018578222100683', META_CAPI_TOKEN: 'token-ficticio', META_TEST_EVENT_CODE: 'TEST123',
};
const answers = PROFILES.local_whatsapp.answers;

function deps(kv = new MemoryKV(), env: Record<string, string> = {}) {
  const d: Deps = { kv, cfg: loadConfig({ ...ENV, ...env }), generate: async () => { throw new Error('não usado'); }, renderPdf: async () => new Uint8Array(), now: () => new Date('2026-12-29T22:00:00Z') };
  const meta: any[] = [];
  const f = async (_url: string, init: { body: string }) => {
    meta.push(JSON.parse(init.body));
    return { ok: true, status: 200 };
  };
  return { d, kv, f, meta };
}
const input = (over: Record<string, unknown> = {}) => ({ sessionId: 'dx-mjq8abcd-ab12cd', answers, consent: 'granted' as const, fbp: 'fb.1.2.3', ip: '200.1.2.3', userAgent: 'Mozilla/5.0', ...over });

describe('registro do diagnóstico e Lead', () => {
  it('diagnóstico completo com consentimento: um Lead no servidor e o mesmo id para o pixel', async () => {
    const { d, f, meta } = deps();
    const r = await registerDiagnostic(d, input(), f);
    expect(r).toEqual({ registered: true, first: true, leadEventId: 'lead_dx-mjq8abcd-ab12cd', pixel: true });
    expect(meta).toHaveLength(1);
    expect(meta[0].data[0]).toMatchObject({ event_name: 'Lead', event_id: 'lead_dx-mjq8abcd-ab12cd', event_source_url: 'https://diagnostico.relatoriorda.com.br/diagnostico', custom_data: { content_name: 'Diagnóstico gratuito' } });
    expect(meta[0].test_event_code).toBe('TEST123');
    expect(JSON.stringify(meta[0])).not.toMatch(/Limpeza de pele|whatsapp_direct/);
  });

  it('dedup persistente: repetir, recarregar ou outra instância com o mesmo armazenamento não reconta', async () => {
    const kv = new MemoryKV();
    const a = deps(kv);
    await registerDiagnostic(a.d, input(), a.f);
    const b = deps(kv);
    const again = await registerDiagnostic(b.d, input(), b.f);
    const noAnswers = await registerDiagnostic(b.d, input({ answers: undefined }), b.f);
    expect(again.pixel).toBe(false);
    expect(noAnswers.pixel).toBe(false);
    expect(a.meta.length + b.meta.length).toBe(1);
  });

  it('chamadas simultâneas da mesma sessão: um Lead só', async () => {
    const { d, f, meta } = deps();
    const rs = await Promise.all([registerDiagnostic(d, input(), f), registerDiagnostic(d, input(), f), registerDiagnostic(d, input(), f)]);
    expect(rs.filter((r) => r.pixel)).toHaveLength(1);
    expect(meta).toHaveLength(1);
  });

  it('sem consentimento registra sem Lead; com consentimento depois, um Lead; recusado nunca', async () => {
    const { d, f, meta, kv } = deps();
    expect((await registerDiagnostic(d, input({ consent: null }), f)).pixel).toBe(false);
    expect(meta).toHaveLength(0);
    expect((await registerDiagnostic(d, input({ consent: 'denied', answers: undefined }), f)).pixel).toBe(false);
    expect(meta).toHaveLength(0);
    expect((await registerDiagnostic(d, input({ answers: undefined }), f)).pixel).toBe(true);
    expect(meta).toHaveLength(1);
    const rec = (await kv.getJSON<DiagnosticRecord>('test/diagnosticos/dx-mjq8abcd-ab12cd'))!.value;
    expect(rec).toMatchObject({ leadServer: 'enviado' });
    expect(JSON.stringify(rec)).not.toMatch(/200\.1\.2\.3|Mozilla|fb\.1/);
  });

  it('casos negativos: sessão inválida, diagnóstico incompleto ou ausente não registram nem geram Lead', async () => {
    const { d, f, meta } = deps();
    await expect(registerDiagnostic(d, input({ sessionId: 'lead_qualquer' }), f)).rejects.toThrow(DiagnosticError);
    await expect(registerDiagnostic(d, input({ sessionId: 'dx-novo1234-zz9911', answers: { campanhas_status: 'ativas' } }), f)).rejects.toThrow(/incompleto/);
    await expect(registerDiagnostic(d, input({ sessionId: 'dx-novo1234-zz9912', answers: undefined }), f)).rejects.toThrow(/incompleto/);
    expect(meta).toHaveLength(0);
  });

  it('limite por conexão por dia contra registros em massa', async () => {
    const { d, f } = deps();
    for (let i = 0; i < LIMITS.perIpDay; i++) await registerDiagnostic(d, input({ sessionId: `dx-lote${String(i).padStart(4, '0')}-aa${String(i).padStart(4, '0')}`, consent: null }), f);
    await expect(registerDiagnostic(d, input({ sessionId: 'dx-lote9999-zz9999', consent: null }), f)).rejects.toMatchObject({ code: 'limite' });
    // Outra conexão continua podendo.
    await expect(registerDiagnostic(d, input({ sessionId: 'dx-lote9998-zz9998', consent: null, ip: '200.9.9.9' }), f)).resolves.toMatchObject({ registered: true });
  });

  it('sem token da Meta: registra e devolve o id ao pixel, sem chamada ao servidor da Meta', async () => {
    const { d, f, meta } = deps(new MemoryKV(), { META_CAPI_TOKEN: '' });
    expect((await registerDiagnostic(d, input(), f)).pixel).toBe(true);
    expect(meta).toHaveLength(0);
  });
});
