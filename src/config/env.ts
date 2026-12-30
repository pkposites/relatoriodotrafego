import type { AppEnvironment } from '../domain/types';

/**
 * Ambiente da aplicação. Padrão: "demo" (nada é enviado a servidores).
 * Produção exige VITE_APP_MODE=production e as funções do servidor configuradas
 * (ver docs/pendencias-externas.md).
 */
const raw = (import.meta.env?.VITE_APP_MODE as string | undefined) ?? 'demo';
export const APP_ENV: AppEnvironment = raw === 'production' || raw === 'test' ? raw : 'demo';
export const IS_DEMO = APP_ENV === 'demo';
// Public business support, confirmed on the official QVN website. No private e-mail.
export const SUPPORT_CONTACT = 'WhatsApp (11) 99191-2707';
export const SUPPORT_URL = 'https://wa.me/5511991912707';
/** Prazo de entrega do especialista — só exibido quando configurado. */
export const SPECIALIST_DEADLINE = (import.meta.env?.VITE_SPECIALIST_DEADLINE as string | undefined) ?? null;
export const API_BASE = '/.netlify/functions';
/** Candidate only. Never enable before approval, revised privacy and Cakto RDT pixel off. */
export const PURCHASE_CONSENT_ON = ((import.meta.env?.VITE_PURCHASE_CONSENT as string | undefined) ?? '') === 'on';
/**
 * Cobrança do Plano. VITE_PAYWALL=off libera o Plano sem pagamento (limites diários no servidor).
 * Padrão: ligada. Para voltar a cobrar, basta remover/alterar a variável e publicar.
 */
export const PAYWALL_ON = ((import.meta.env?.VITE_PAYWALL as string | undefined) ?? 'on') !== 'off';
/** Plano liberado sem pagamento (só fora da demonstração). */
export const IS_FREE = !IS_DEMO && !PAYWALL_ON;
/** Chave pública do Cloudflare Turnstile (anti-robô no pedido). Vazio = desligado. */
export const TURNSTILE_SITE_KEY = ((import.meta.env?.VITE_TURNSTILE_SITE_KEY as string | undefined) ?? '').trim();
