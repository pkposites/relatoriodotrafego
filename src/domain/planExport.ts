import type { PlanOutput } from '../ai/outputSchema';

/** Derivados do plano para o cliente copiar ou editar. Não muda o PlanOutput nem inventa dados. */

export function checklistText(plan: PlanOutput): string {
  const lines = plan.action_plan.map((t) => `[ ] ${t.day} · ${t.task} (${t.owner}, ${t.minutes} min)`);
  return ['Plano de sete dias', ...lines, '', `Revisar em ${plan.measurement_plan.review_in_days} dias.`].join('\n');
}

const cell = (v: string | number) => {
  const s = String(v);
  // Evita que a planilha trate texto como fórmula e escapa aspas.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[;"\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function checklistCsv(plan: PlanOutput): string {
  const head = ['Etapa', 'Tarefa', 'Responsável', 'Minutos', 'Feito (sim/não)', 'Prova de conclusão'];
  const rows = plan.action_plan.map((t) => [t.day, t.task, t.owner, t.minutes, '', '']);
  // ; e BOM para abrir certo no Excel em português.
  return '\uFEFF' + [head, ...rows].map((r) => r.map(cell).join(';')).join('\r\n');
}

export const weekMinutes = (plan: PlanOutput) => plan.action_plan.filter((t) => t.day.startsWith('Dia ')).reduce((s, t) => s + t.minutes, 0);
