/**
 * Configuração do servidor, lida SOMENTE de variáveis de ambiente da Netlify.
 * Nenhuma chave fica no código ou no navegador. Ver docs/pendencias-externas.md.
 */
export interface ServerConfig {
  mode: 'demo' | 'test' | 'production';
  publicBaseUrl: string;
  openai: { apiKey: string; model: string; maxOutputTokens: number; timeoutMs: number; maxAttempts: number };
  payment: {
    provider: 'hmac_generico' | 'mercadopago' | 'cakto';
    webhookSecret: string;
    signatureHeader: string;
    refParam: string;
    checkoutUrls: { plano: string; especialista: string };
    expectedCents: { plano: number; especialista: number };
    /** Só com provider "mercadopago". Token de acesso da aplicação (servidor). */
    mpAccessToken: string;
    /** Só com provider "cakto": data.product.id deste produto. Vazio = nenhum aviso é aceito. */
    caktoProductId: string;
    /** Só com provider "cakto": data.offer.id aceitos (id curto da oferta). Vazio = nenhum aviso é aceito. */
    caktoAllowedOffers: string[];
  };
  /** API de Conversões da Meta (servidor). Sem token, nada é enviado. */
  meta: {
    pixelId: string;
    token: string;
    apiVersion: string;
    testEventCode: string;
    /** true: o servidor envia o Purchase. Deixe false enquanto a Cakto for a emissora (nunca os dois). */
    purchase: boolean;
  };
  /**
   * Cobrança ligada? PAYWALL=off libera o Plano sem pagamento (com limites diários).
   * Padrão: ligada, para que um erro de configuração nunca libere o produto pago.
   */
  paywall: boolean;
  free: { dailyLimit: number; perIpDay: number; perEmailDay: number };
  /** Cloudflare Turnstile (verificação anti-robô no pedido). Vazio = desligado. */
  turnstileSecret: string;
  downloadSecret: string;
  internalSecret: string;
  supportContact: string | null;
  allowDeterministicFallback: boolean;
}

export class ConfigError extends Error {
  constructor(public missing: string[]) {
    super(`Configuração ausente: ${missing.join(', ')}`);
  }
}

export function loadConfig(env: Record<string, string | undefined> = process.env): ServerConfig {
  const mode = env.APP_MODE === 'production' || env.APP_MODE === 'test' ? env.APP_MODE : 'demo';
  const req = (k: string) => env[k] ?? '';
  const missing: string[] = [];
  const need = (k: string) => {
    if (!env[k]) missing.push(k);
    return req(k);
  };
  const mp = env.PAYMENT_PROVIDER === 'mercadopago';
  const cakto = env.PAYMENT_PROVIDER === 'cakto';
  const secretName = mp ? 'MP_WEBHOOK_SECRET' : cakto ? 'CAKTO_WEBHOOK_SECRET' : 'PAYMENT_WEBHOOK_SECRET';
  const paywall = env.PAYWALL !== 'off';
  const int = (v: string | undefined, def: number, max: number) => Math.max(0, Math.min(max, Number.isFinite(Number(v)) && v !== undefined && v !== '' ? Math.floor(Number(v)) : def));
  const cfg: ServerConfig = {
    mode,
    publicBaseUrl: mode === 'demo' ? '' : need('PUBLIC_BASE_URL'),
    openai: {
      apiKey: mode === 'demo' ? '' : need('OPENAI_API_KEY'),
      model: mode === 'demo' ? '' : need('OPENAI_MODEL'),
      maxOutputTokens: Number(env.OPENAI_MAX_OUTPUT_TOKENS ?? 12000),
      timeoutMs: Number(env.OPENAI_TIMEOUT_MS ?? 120000),
      maxAttempts: Math.min(3, Number(env.OPENAI_MAX_ATTEMPTS ?? 2)),
    },
    payment: {
      provider: mp ? 'mercadopago' : cakto ? 'cakto' : 'hmac_generico',
      webhookSecret: mode === 'demo' || !paywall ? req(secretName) : need(secretName),
      signatureHeader: (env.PAYMENT_SIGNATURE_HEADER ?? 'x-signature').toLowerCase(),
      refParam: env.PAYMENT_REF_PARAM ?? (cakto ? 'callback' : 'ref'),
      // Com Mercado Pago o link é criado por pedido; não há link fixo.
      checkoutUrls: { plano: mode === 'demo' || mp || !paywall ? req('CHECKOUT_URL_PLANO') : need('CHECKOUT_URL_PLANO'), especialista: req('CHECKOUT_URL_ESPECIALISTA') },
      expectedCents: { plano: Number(env.PRICE_CENTS_PLANO ?? 6790), especialista: Number(env.PRICE_CENTS_ESPECIALISTA ?? 19700) },
      mpAccessToken: mode === 'demo' || !mp || !paywall ? req('MP_ACCESS_TOKEN') : need('MP_ACCESS_TOKEN'),
      caktoProductId: cakto && paywall && mode !== 'demo' ? need('CAKTO_PRODUCT_ID') : req('CAKTO_PRODUCT_ID'),
      caktoAllowedOffers: (cakto && paywall && mode !== 'demo' ? need('CAKTO_ALLOWED_OFFERS') : req('CAKTO_ALLOWED_OFFERS')).split(',').map((s) => s.trim()).filter(Boolean),
    },
    meta: {
      pixelId: req('META_PIXEL_ID'),
      token: req('META_CAPI_TOKEN'),
      apiVersion: env.META_API_VERSION || 'v24.0',
      testEventCode: req('META_TEST_EVENT_CODE'),
      purchase: env.META_CAPI_PURCHASE === 'true',
    },
    paywall,
    // Limites do acesso gratuito: travam o custo máximo da IA por dia.
    turnstileSecret: req('TURNSTILE_SECRET_KEY'),
    free: { dailyLimit: int(env.FREE_DAILY_LIMIT, 30, 500), perIpDay: int(env.FREE_PER_IP_DAY, 2, 20), perEmailDay: int(env.FREE_PER_EMAIL_DAY, 1, 10) },
    downloadSecret: mode === 'demo' ? '' : need('DOWNLOAD_SIGNING_SECRET'),
    internalSecret: mode === 'demo' ? '' : need('INTERNAL_TASK_SECRET'),
    supportContact: env.SUPPORT_CONTACT ?? null,
    allowDeterministicFallback: env.ALLOW_DETERMINISTIC_FALLBACK === 'true',
  };
  if (missing.length) throw new ConfigError(missing);
  return cfg;
}
