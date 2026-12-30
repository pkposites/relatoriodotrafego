/**
 * Lead no navegador: só sai com o id que o servidor devolve depois de registrar o diagnóstico,
 * com consentimento, uma vez. O navegador não manda Lead à API de Conversões (o servidor já mandou).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

const flush = () => new Promise((r) => setTimeout(r, 0));

async function setup(consent: 'granted' | 'denied' | null, server: (body: any) => { status: number; body: any } = defaultServer()) {
  vi.stubEnv('VITE_META_PIXEL_ID', '123');
  vi.stubEnv('VITE_CAPI', 'on');
  vi.stubEnv('VITE_APP_MODE', 'test');
  const store = new Map<string, string>();
  if (consent) store.set('rdt:consent:v1', consent);
  const calls: { url: string; body: any }[] = [];
  const fbqCalls: unknown[][] = [];
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
  const fbq = Object.assign((...args: unknown[]) => void fbqCalls.push(args), { queue: [], loaded: true, version: '2.0', push: null });
  vi.stubGlobal('window', { fbq });
  vi.stubGlobal('document', { cookie: '_fbp=fb.1.2.3', head: { appendChild: () => undefined }, createElement: () => ({}) });
  vi.stubGlobal('location', { origin: 'https://diagnostico.relatoriorda.com.br', pathname: '/diagnostico' });
  vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    if (url.endsWith('/diagnostic-complete')) {
      const r = server(body);
      return new Response(JSON.stringify(r.body), { status: r.status });
    }
    return new Response('{}');
  });
  const px = await import('./metaPixel');
  const an = await import('./analytics');
  if (consent === 'granted') px.loadPixel();
  const leadsPixel = () => fbqCalls.filter((c) => c[0] === 'track' && c[1] === 'Lead');
  const registers = () => calls.filter((c) => c.url.endsWith('/diagnostic-complete'));
  const capiLeads = () => calls.filter((c) => c.url.endsWith('/capi-event') && c.body.event_name === 'Lead');
  return { px, an, store, leadsPixel, registers, capiLeads };
}

/** Servidor simulado com a mesma regra do real: Lead uma vez por sessão, só com consentimento. */
function defaultServer() {
  const sessions = new Map<string, { lead: boolean }>();
  return (b: any) => {
    let s = sessions.get(b.sessionId);
    if (!s) {
      if (!b.answers) return { status: 400, body: { error: 'Diagnóstico incompleto.' } };
      s = { lead: false };
      sessions.set(b.sessionId, s);
    }
    const pixel = b.consent === 'granted' && !s.lead;
    if (pixel) s.lead = true;
    return { status: 200, body: { registered: true, first: true, leadEventId: `lead_${b.sessionId}`, pixel } };
  };
}

const answers = { campanhas_status: 'ativas' };

describe('Lead do diagnóstico no navegador', () => {
  it('com consentimento: registra no servidor e o pixel usa o id devolvido; nada de Lead pelo capi-event', async () => {
    const { an, leadsPixel, registers, capiLeads } = await setup('granted');
    an.diagnosisCompleted('dx-ensaio-abc123', 180, answers);
    await flush();
    expect(registers()).toHaveLength(1);
    expect(registers()[0].body).toMatchObject({ sessionId: 'dx-ensaio-abc123', consent: 'granted', fbp: 'fb.1.2.3' });
    expect(leadsPixel()).toHaveLength(1);
    expect(leadsPixel()[0][3]).toEqual({ eventID: 'lead_dx-ensaio-abc123' });
    expect(capiLeads()).toHaveLength(0);
  });

  it('concluir de novo ou voltar ao resultado não reconta', async () => {
    const { an, leadsPixel, registers } = await setup('granted');
    an.diagnosisCompleted('dx-ensaio-abc123', 180, answers);
    await flush();
    expect(an.diagnosisCompleted('dx-ensaio-abc123', 30, answers)).toBe(false);
    await an.syncDiagnosis('dx-ensaio-abc123', answers);
    expect(registers()).toHaveLength(1);
    expect(leadsPixel()).toHaveLength(1);
  });

  it('servidor fora do ar: a experiência segue, nenhum Lead sai; no resultado tenta de novo e conta uma vez', async () => {
    let down = true;
    const real = defaultServer();
    const { an, leadsPixel } = await setup('granted', (b) => (down ? { status: 500, body: { error: 'fora' } } : real(b)));
    expect(an.diagnosisCompleted('dx-ensaio-abc123', 180, answers)).toBe(true);
    await flush();
    expect(leadsPixel()).toHaveLength(0);
    down = false;
    await an.syncDiagnosis('dx-ensaio-abc123', answers);
    await an.syncDiagnosis('dx-ensaio-abc123', answers);
    expect(leadsPixel()).toHaveLength(1);
  });

  it('sem consentimento: registra, sem Lead; aceitou depois: um Lead com o mesmo id', async () => {
    const { px, an, store, leadsPixel, registers } = await setup(null);
    store.set('rdt:quiz:v3', JSON.stringify({ sessionId: 'dx-ensaio-abc123', answers, screen: 11, startedAt: '2026-12-29T22:00:00Z', completedAt: '2026-12-29T22:04:00Z' }));
    an.diagnosisCompleted('dx-ensaio-abc123', 180, answers);
    await flush();
    expect(registers()[0].body.consent).toBeNull();
    expect(leadsPixel()).toHaveLength(0);
    px.setConsent('granted');
    await flush();
    await flush();
    expect(registers()).toHaveLength(2);
    expect(registers()[1].body.answers).toBeUndefined();
    expect(leadsPixel()).toHaveLength(1);
    expect(leadsPixel()[0][3]).toEqual({ eventID: 'lead_dx-ensaio-abc123' });
  });

  it('recusou: registra o diagnóstico, nenhum Lead, nem depois', async () => {
    const { px, an, leadsPixel } = await setup('denied');
    an.diagnosisCompleted('dx-ensaio-abc123', 180, answers);
    await flush();
    px.setConsent('denied');
    await flush();
    expect(leadsPixel()).toHaveLength(0);
  });

  it('o navegador não consegue mandar Lead avulso pela API de Conversões: o servidor recusa o nome', async () => {
    const { parseBrowserEvent } = await import('../../netlify/functions/_lib/capi');
    expect(parseBrowserEvent({ event_name: 'Lead', event_id: 'lead_dx-ensaio-abc123', event_source_url: 'https://diagnostico.relatoriorda.com.br/x' }, 'https://diagnostico.relatoriorda.com.br')).toBeNull();
  });
});
