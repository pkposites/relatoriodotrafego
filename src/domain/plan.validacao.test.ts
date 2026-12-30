/** Critérios de aceite da revisão de 29/12/2026 (mapa de conversão, teto semanal e exemplo B fictício). */
import { describe, expect, it } from 'vitest';
import { calculate } from './calculations';
import { buildDiagnostic } from './diagnostic';
import { buildPlan } from './plan';
import { PROFILES } from './profiles';
import type { Answers, MetricsInput } from './types';

function plan(answers: Answers, metrics?: MetricsInput) {
  const d = buildDiagnostic({ id: 'validacao', environment: 'test', answers, metrics, createdAt: '2026-12-29T00:00:00Z', links: [] });
  return buildPlan(d, answers);
}
const weekMinutes = (p: ReturnType<typeof plan>) => p.action_plan.filter((t) => t.day.startsWith('Dia ')).reduce((s, t) => s + t.minutes, 0);

describe('mapa de conversão: anúncio não é "medido" só porque a plataforma registra cliques', () => {
  it('sem investimento exato: declarado, não verificado', () => {
    const p = PROFILES.local_whatsapp;
    const m: MetricsInput = { ...p.metrics!, values: { ...p.metrics!.values, investimento: { value: 1800, precision: 'estimado', source: 'estimativa_pessoal' } } };
    const ad = plan(p.answers, m).conversion_map.find((s) => s.stage === 'Anúncio')!;
    expect(ad.status).toBe('estimado');
    expect(ad.note).toMatch(/não verificado/);
  });
  it('sem números: também não vira "medido"', () => {
    const ad = plan(PROFILES.local_whatsapp.answers).conversion_map.find((s) => s.stage === 'Anúncio')!;
    expect(ad.status).not.toBe('medido');
  });
  it('com investimento exato: medido, sem dizer que cliques foram conferidos', () => {
    const p = PROFILES.local_whatsapp;
    const ad = plan(p.answers, p.metrics).conversion_map.find((s) => s.stage === 'Anúncio')!;
    expect(ad.status).toBe('medido');
    expect(ad.note).toMatch(/não foram conferidos/);
  });
});

describe('plano de 7 dias respeita o tempo TOTAL da semana informado', () => {
  for (const [faixa, teto] of [['menos_1h', 60], ['1_3h', 180], ['3_6h', 360]] as const) {
    for (const id of Object.keys(PROFILES)) {
      it(`${id} com ${faixa}: no máximo ${teto} min nos dias 1 a 7`, () => {
        const a = { ...PROFILES[id].answers, b_tempo_semanal: faixa };
        expect(weekMinutes(plan(a, PROFILES[id].metrics))).toBeLessThanOrEqual(teto);
      });
    }
  }
  it('o que não coube vai para a semana 2, sem sumir', () => {
    const a = { ...PROFILES.local_whatsapp.answers, b_tempo_semanal: 'menos_1h' };
    const p = plan(a, PROFILES.local_whatsapp.metrics);
    const texto = p.action_plan.map((t) => t.task).join(' | ');
    for (const pr of p.priorities) expect(texto).toContain(pr.action.what);
  });
});

describe('exemplo B fictício (Meta → WhatsApp): números derivados, não resultado verificado', () => {
  it('R$ 1.800, 140 contatos e 14 vendas estimadas a R$ 180: CPL R$ 12,86, custo por venda R$ 128,57, ROAS 1,40', () => {
    const p = PROFILES.local_whatsapp;
    const c = calculate(p.answers, p.metrics);
    const get = (id: string) => c.find((x) => x.id === id);
    expect(get('cpl')!.value).toBeCloseTo(12.857, 2);
    expect(get('cpl')!.precision).toBe('estimado');
    expect(get('roas')!.value).toBeCloseTo(1.4, 2);
    expect(get('roas')!.precision).toBe('estimado');
    expect(1800 / 14).toBeCloseTo(128.57, 2);
  });
});

import { checklistCsv, checklistText, weekMinutes as wm } from './planExport';
describe('checklist copiável e CSV editável derivados do plano', () => {
  it('um item por tarefa, CSV com cabeçalho e sem fórmula', () => {
    const p = plan({ ...PROFILES.local_whatsapp.answers, b_tempo_semanal: '1_3h' }, PROFILES.local_whatsapp.metrics);
    const txt = checklistText(p);
    expect(txt.split('\n').filter((l) => l.startsWith('[ ]'))).toHaveLength(p.action_plan.length);
    const csv = checklistCsv(p).replace('\uFEFF', '');
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe('Etapa;Tarefa;Responsável;Minutos;Feito (sim/não);Prova de conclusão');
    expect(lines).toHaveLength(p.action_plan.length + 1);
    expect(csv).not.toMatch(/(^|;)=/m);
    expect(wm(p)).toBeLessThanOrEqual(180);
  });
});
