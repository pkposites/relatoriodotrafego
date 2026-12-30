# Configurações externas pendentes

Estado em 01/11/2026: OpenAI testada de verdade (seção 2.3); pagamento real ainda não. **O site está em produção com a cobrança desligada**: o Plano é gerado pela IA no servidor, grátis por tempo limitado e com limites diários (seção 2.4). A cobrança pela Cakto entra no próximo passo.

## 1. Decisões do responsável (bloqueiam a produção)

| Item | Por quê |
|---|---|
| Pagamento pela **Cakto** | Checkout do Plano: `https://pay.cakto.com.br/4jcq93j_1257574` (R$ 67,90 + taxa de serviço de R$ 0,99 do comprador, a decidir). Webhook recebido direto pela função `payment-webhook` da Netlify, que confere `X-Cakto-Signature` (HMAC de timestamp e corpo cru) conforme docs.cakto.com.br. Falta configurar as variáveis e o webhook da seção 2.2. |
| Credenciais e webhook do **Mercado Pago** (em espera) | Adaptador implementado (`netlify/functions/_lib/mercadopago.ts`), testado só com respostas simuladas. Falta configurar a aplicação no painel e as variáveis abaixo. Ver seção 2.1. |
| Afirmação “mais de 45 contas ativas” | Fica em `src/content/pending.ts` com `confirmed: false` e não aparece no site. |
| Foto de Robson e credenciais verificáveis | Mesma pendência; a seção mostra espaço reservado. |
| Preço anterior de R$ 149,00 riscado | Removido até haver fundamento comercial documentado. |
| Prazo do Diagnóstico com Especialista | Hoje: “informado antes do pagamento”. Configurar `VITE_SPECIALIST_DEADLINE`. |
| Canal de suporte | `VITE_SUPPORT_CONTACT` (site) e `SUPPORT_CONTACT` (servidor). |
| Materiais da metodologia | Instruções do GPT atual, metodologia, exemplos de bons relatórios, regras de negócio, tom. Entram em `buildSystemPrompt(materials)`; nada foi inventado. **Um link de GPT personalizado não pode ser chamado pela API**: as instruções precisam ser copiadas como texto. |
| Revisão final de privacidade e termos para produção | O texto atual descreve o fluxo real, mas está marcado como rascunho. |
| Modelo da OpenAI e limites de custo | Escolher `OPENAI_MODEL` medindo qualidade e custo com os perfis de `src/domain/profiles.ts`. Não fixei um modelo. |

## 2. Variáveis de ambiente na Netlify (servidor)

| Variável | Uso |
|---|---|
| `APP_MODE` | `production` ou `test` (padrão `demo`) |
| `PUBLIC_BASE_URL` | URL pública do site (para disparar a função de geração) |
| `OPENAI_API_KEY` | Chave da OpenAI — **só no painel da Netlify, nunca no código nem no chat** |
| `OPENAI_MODEL` | Modelo escolhido |
| `OPENAI_MAX_OUTPUT_TOKENS`, `OPENAI_TIMEOUT_MS`, `OPENAI_MAX_ATTEMPTS` | Limites (padrões 12000, 120000 ms, 2; tentativas no máximo 3) |
| `PAYMENT_PROVIDER` | `mercadopago` ou `hmac_generico` (padrão; usado nos testes) |
| `MP_ACCESS_TOKEN` | Token de acesso da aplicação do Mercado Pago — **só no painel da Netlify** |
| `MP_WEBHOOK_SECRET` | Assinatura secreta dos webhooks do Mercado Pago |
| `PAYMENT_WEBHOOK_SECRET`, `PAYMENT_SIGNATURE_HEADER` | Só para `hmac_generico` |
| `PAYMENT_REF_PARAM`, `CHECKOUT_URL_PLANO`, `CHECKOUT_URL_ESPECIALISTA` | Só para `hmac_generico` (link fixo + referência do pedido) |
| `PRICE_CENTS_PLANO`, `PRICE_CENTS_ESPECIALISTA` | Valores esperados (padrões 6790 e 19700) |
| `DOWNLOAD_SIGNING_SECRET` | Assinatura dos links de download |
| `INTERNAL_TASK_SECRET` | Autoriza a chamada interna da função de geração |
| `ALLOW_DETERMINISTIC_FALLBACK` | `true` para entregar o plano por regras se a IA falhar (padrão: não; o pedido vai para “falha” com mensagem honesta) |

Site (build): `VITE_APP_MODE=production`, `VITE_SUPPORT_CONTACT`, `VITE_SPECIALIST_DEADLINE`.

### 2.2 Cakto + Meta (tudo na Netlify, sem Worker)

Netlify (servidor): `PAYMENT_PROVIDER=cakto`, `CHECKOUT_URL_PLANO=https://pay.cakto.com.br/4jcq93j_1257574`, `PAYMENT_REF_PARAM=callback` (padrão com cakto), `CAKTO_WEBHOOK_SECRET` (o segredo do webhook na Cakto), `CAKTO_PRODUCT_ID` (`data.product.id` deste produto), `CAKTO_ALLOWED_OFFERS` (`data.offer.id` da oferta de R$ 67,90), `META_PIXEL_ID=2018578222100683`, `META_CAPI_TOKEN` (segredo), `META_CAPI_PURCHASE=false` enquanto a Cakto for a emissora do Purchase.
Fechado por padrão: sem `CAKTO_PRODUCT_ID` e `CAKTO_ALLOWED_OFFERS`, nenhum aviso libera pedido; com `PAYWALL=on`, o servidor nem sobe sem eles.
Regras do aviso: evento com o status certo (`paid`, `refused`, `refunded`, `chargedback`/`MED`), produto e oferta oficiais, oferta principal, `currency` BRL explícita, callback `rdt_...`; na aprovação, `baseAmount` e `offer.price` iguais a R$ 67,90, `discount` zero e `amount` não menor que o preço (a taxa do comprador fica acima e não conta). O pedido fica preso ao `data.id` que o liberou: só essa transação reembolsa ou estorna.
Netlify (site): `VITE_CAPI=on` para PageView e demais eventos irem também pela função `capi-event` (limite por conexão por dia; Lead e Purchase recusados ali).
Lead: só pela função `diagnostic-complete`, que confere o diagnóstico completo (sem guardar as respostas), registra a sessão uma vez, manda o Lead à Meta com consentimento e devolve o id `lead_<sessão>` para o pixel usar o mesmo. Limites: 10 registros por conexão por dia, 1000 no total.
Cakto: webhook para `https://diagnostico.relatoriorda.com.br/.netlify/functions/payment-webhook` com `purchase_approved`, `purchase_refused`, `refund` e `chargeback`. Pixel `2018578222100683` + token no produto continuam emitindo InitiateCheckout e Purchase até a troca de emissor.
Troca de emissor (só depois de validar): tirar pixel e token deste produto na Cakto e então `META_CAPI_PURCHASE=true`. Nunca os dois.
Correspondência automática do conjunto de dados: NÃO mexer. O conjunto é compartilhado com outras páginas; desligar mudaria a medição delas. No RDT, a proteção é própria: pixel com `autoConfig` desligado, nada sai sem consentimento e o servidor não manda nome, e-mail ou telefone.
Fila: avisos válidos ficam em `<modo>/cakto-inbox/` no Netlify Blobs; `payment-reconcile` reaplica a cada 5 min; `payment-health` (Bearer `INTERNAL_TASK_SECRET`) mostra só contagens. Alertas nos logs: `[pagamento-pendente]`, `[pagamento-desistiu]`, `[purchase-pendente]`, `[entrega-perdida]`, `[fila-cakto]`.

### 2.1 Mercado Pago (Checkout Pro, em espera)

Conferido no SDK oficial `mercadopago` 3.6.1, porque a documentação do Mercado Pago não abre a partir deste ambiente.

- **Criação do pagamento:** `POST /checkout/preferences` com `external_reference` = id do pedido, item com o preço esperado e retorno para `/pedido/<id>`. No modo `test` o site usa `sandbox_init_point`.
- **Webhook:** URL `<site>/.netlify/functions/payment-webhook`, evento **Pagamentos**. O aviso só é aceito com `x-signature` válido: `v1` = HMAC-SHA256 da assinatura secreta sobre `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`, com no máximo 10 minutos de diferença.
- **Estado do pagamento:** nunca é lido do aviso. O servidor consulta `GET /v1/payments/<id>` com o token e libera só `approved`, com o valor esperado e `live_mode` igual ao ambiente (teste não libera produção). `refunded` e `charged_back` encerram o pedido.

### 2.4 Plano grátis por tempo limitado (cobrança desligada)

Ligado com `PAYWALL=off` (funções, painel da Netlify) e `VITE_PAYWALL = "off"` (site, `netlify.toml`). Padrão do código: cobrança **ligada**, para que um erro de configuração nunca libere o produto pago.

Proteções contra abuso do uso da IA (todas no servidor):

| Proteção | Valor (variável) |
|---|---|
| Planos por e-mail por dia (e-mail canônico: sem maiúsculas, sem `+apelido`, Gmail sem pontos) | 1 (`FREE_PER_EMAIL_DAY`) |
| Planos por conexão (IP informado pela Netlify) por dia | 2 (`FREE_PER_IP_DAY`) |
| Planos grátis no total por dia — teto de custo | 30 (`FREE_DAILY_LIMIT`) |
| Gerações por pedido | 1 (no máximo 3 execuções se falhar, 2 chamadas à IA cada) |
| Anti-robô Cloudflare Turnstile no pedido | liga com `TURNSTILE_SECRET_KEY` (funções) + `VITE_TURNSTILE_SITE_KEY` (site) |
| Teste da IA | só com `INTERNAL_TASK_SECRET` |

Contadores zeram à meia-noite de Brasília. E-mail e IP ficam só como hash com segredo. Pior caso de custo por dia: 30 pedidos × 6 chamadas ≈ US$ 4,50; o uso normal é ~US$ 0,02 por plano. Recomendado: limite de gasto mensal no painel da OpenAI (Settings › Limits).

**Para voltar a cobrar:** `VITE_PAYWALL = "on"` no `netlify.toml`, `PAYWALL=on` no painel, variáveis da Cakto (seção 2.2) e novo deploy. Pedidos gratuitos já gerados continuam válidos.

### 2.3 Teste da IA (sem pedido nem pagamento)

`POST /.netlify/functions/ai-test-background` com o cabeçalho `x-internal-secret` (= `INTERNAL_TASK_SECRET`) e corpo `{"perfil":"local_whatsapp","run":"teste-01"}` gera um plano com a IA real para um perfil fictício de `src/domain/profiles.ts`. O resultado sai em `GET /.netlify/functions/ai-test?run=teste-01` (JSON com tempo, tentativas e uso de tokens) e `&pdf=1` (PDF). Variáveis já configuradas: `OPENAI_MODEL=gpt-5.4-mini`, `PUBLIC_BASE_URL`, `INTERNAL_TASK_SECRET`, `DOWNLOAD_SIGNING_SECRET`; `OPENAI_API_KEY` colocada pelo responsável.

## 3. Infraestrutura

- **Netlify Blobs**: store `relatorio-do-trafego`, criada no primeiro uso. As chaves são separadas por ambiente (`test/…`, `production/…`).
- **Funções**: `netlify/functions/*.mts`. A geração roda em segundo plano (`generate-plan-background`). O empacotamento foi verificado localmente com esbuild; a implantação real não foi testada.
- **Domínio**: `diagnostico.relatoriorda.com.br` (registro CNAME `diagnostico` → `relatoriodotrafego.netlify.app`). Com o domínio ativo, usar `PUBLIC_BASE_URL=https://diagnostico.relatoriorda.com.br` e apontar os webhooks de pagamento para ele.

## 4. Antes de ligar a produção

1. Rodar em `APP_MODE=test` com as credenciais e as contas de teste do Mercado Pago.
2. Usar a simulação de webhook do painel e um pagamento de teste aprovado, recusado e repetido, e conferir os estados.
3. Gerar planos com os 9 perfis de `profiles.ts` e o modelo escolhido; ler os PDFs e registrar custo e tempo por relatório.
4. Conferir que o e-mail não aparece nos logs da OpenAI (`store: false` está ativo nas chamadas).
5. Só então trocar para `production`.

## 5. Fase posterior (não implementado)

- Upload de prints e relatórios: tipo, tamanho, retenção e exclusão; conteúdo tratado como evidência, nunca como instrução.
- Leitura automática de URLs: bloqueio de endereços locais e internos e sem execução de scripts.
- Envio por e-mail ou WhatsApp.
- Painel interno real com autenticação.
- Upgrade do Plano para o Especialista.
