import { ArrowLeft, Check, FlaskConical, Lock } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Button, Card, LinkButton } from '../components/ui';
import { SupportLink } from '../components/SupportLink';
import { IS_DEMO, IS_FREE, APP_ENV, TURNSTILE_SITE_KEY, PURCHASE_CONSENT_ON } from '../config/env';
import { getConsent, onConsentChange } from '../lib/metaPixel';
import { revokePurchaseForOrder } from '../lib/purchaseConsentClient';
import { PRODUCTS } from '../data/plans';
import { track } from '../lib/analytics';
import { api } from '../lib/api';
import { getOrder, loadOrders, loadQuiz, newId, saveOrder } from '../lib/storage';
import { findRecoverablePaidOrder, safeCheckoutUrl } from '../lib/checkoutRecovery';

const FREE_STEPS = [
  'Sem pagamento por tempo limitado: 1 plano por e-mail por dia.',
  'Aprofundamento opcional: gere com o que já informou ou responda blocos curtos (pule o que não souber).',
  'O sistema monta e confere o plano. Só mostramos “pronto” quando o PDF existe e passou na verificação.',
  'Download protegido do PDF pelo link do pedido. Se algo falhar, avisamos com honestidade.',
];

declare global {
  interface Window {
    turnstile?: { render: (el: HTMLElement, opts: Record<string, unknown>) => string; reset: (id?: string) => void };
  }
}

/** Verificação anti-robô (Cloudflare Turnstile), só quando a chave pública está configurada. */
function useTurnstile(enabled: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const widget = useRef<string>();
  const [token, setToken] = useState<string>();
  useEffect(() => {
    if (!enabled || !ref.current) return;
    const el = ref.current;
    const render = () => {
      if (!window.turnstile || widget.current) return;
      widget.current = window.turnstile.render(el, {
        sitekey: TURNSTILE_SITE_KEY,
        language: 'pt-br',
        callback: (t: string) => setToken(t),
        'expired-callback': () => setToken(undefined),
        'error-callback': () => setToken(undefined),
      });
    };
    if (window.turnstile) render();
    else if (!document.getElementById('cf-turnstile')) {
      const sc = document.createElement('script');
      sc.id = 'cf-turnstile';
      sc.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      sc.async = true;
      sc.onload = render;
      document.head.appendChild(sc);
    } else document.getElementById('cf-turnstile')!.addEventListener('load', render);
  }, [enabled]);
  const reset = () => {
    setToken(undefined);
    window.turnstile?.reset(widget.current);
  };
  return { ref, token, reset };
}

const STEPS = [
  'Confirme o pagamento na Cakto e volte ao pedido, neste navegador.',
  'Gere seu PDF com as respostas do diagnóstico ou adicione informações opcionais.',
  'Aguarde a conferência e baixe o PDF em Meus pedidos.',
];

export default function Checkout() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const product = params.get('produto') === 'especialista' ? PRODUCTS.especialista : PRODUCTS.plano;
  const quiz = useMemo(() => loadQuiz(), []);
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [purchaseOptIn, setPurchaseOptIn] = useState(false);
  const [withdrawalNotSaved, setWithdrawalNotSaved] = useState(false);
  const optInWithdrawn = useRef(false);
  useEffect(() => onConsentChange((choice) => {
    if (choice !== 'granted') { optInWithdrawn.current = true; setPurchaseOptIn(false); }
  }), []);
  const needsHuman = !IS_DEMO && !!TURNSTILE_SITE_KEY;
  const human = useTurnstile(needsHuman);
  const free = IS_FREE && product.id === 'plano';
  const specialist = product.id === 'especialista';
  const steps = free ? FREE_STEPS : specialist ? [
    'Pagamento em ambiente da plataforma de pagamento. A confirmação vem da própria plataforma.',
    'Robson combina pelo WhatsApp o envio dos materiais e a leitura do seu caso.',
  ] : STEPS;
  const optionalPurchaseMeasurement = PURCHASE_CONSENT_ON && !IS_DEMO && !free && product.id === 'plano';
  const recovering = !IS_DEMO && !free && quiz?.completedAt
    ? findRecoverablePaidOrder(loadOrders(), APP_ENV, quiz.sessionId, product.id === 'especialista' ? 'especialista' : 'plano')
    : undefined;

  if (!quiz?.completedAt) {
    return (
      <div className="mx-auto max-w-lg px-4 py-16 text-center sm:px-6">
        <h1 className="text-2xl font-bold">Primeiro, o diagnóstico gratuito</h1>
        <p className="mt-2 text-ink-soft">O plano é montado a partir das suas respostas. Leva poucos minutos.</p>
        <LinkButton to="/diagnostico" size="lg" className="mt-6">Fazer o diagnóstico</LinkButton>
      </div>
    );
  }

  if (withdrawalNotSaved) {
    return <div className="mx-auto max-w-lg px-4 py-16 text-center sm:px-6">
      <h1 className="text-2xl font-bold">Retirada de autorização ainda não confirmada</h1>
      <p className="mt-2 text-ink-soft">Não foi possível guardar a retirada neste navegador nem confirmá-la no servidor. Nenhum pagamento foi iniciado. Fale com o <SupportLink /> antes de abrir o pagamento. A compra não exige autorização de publicidade.</p>
    </div>;
  }

  if (recovering) {
    return (
      <div className="mx-auto max-w-lg px-4 py-16 text-center sm:px-6">
        <h1 className="text-2xl font-bold">Seu pedido já está salvo</h1>
        <p className="mt-2 text-ink-soft">Volte ao mesmo pedido para conferir o pagamento ou baixar o plano. Não é necessário criar ou pagar outro pedido.</p>
        <LinkButton to={'/pedido/' + encodeURIComponent(recovering.id)} className="mt-6">Acompanhar meu pedido</LinkButton>
        <Link to="/meus-pedidos" className="mt-4 block text-sm font-semibold text-brand hover:underline">Ver todos os pedidos deste navegador</Link>
      </div>
    );
  }

  const start = async () => {
    setError(undefined);
    track('checkout_inicio', { plan: product.id });
    const links = typeof quiz.answers.link === 'string' && quiz.answers.link ? [{ url: quiz.answers.link, status: 'informado' as const }] : [];
    if (IS_DEMO) {
      const id = newId('demo');
      saveOrder({ id, product: product.id === 'especialista' ? 'especialista' : 'plano', environment: 'demo', diagnosticId: quiz.sessionId, answers: quiz.answers, links, status: 'aguardando_pagamento', createdAt: new Date().toISOString() });
      navigate(`/pedido/${id}`);
      return;
    }
    if (!/^\S+@\S+\.\S+$/.test(email)) return setError('Informe um e-mail válido para identificar seu pedido e oferecer suporte.');
    if (needsHuman && !human.token) return setError('Confirme que você não é um robô (caixa acima do botão).');
    setBusy(true);
    try {
      const productId = product.id === 'especialista' ? 'especialista' : 'plano';
      const purchaseChoice = optionalPurchaseMeasurement
        ? { version: 1 as const, granted: purchaseOptIn && !optInWithdrawn.current, useSiteCookies: getConsent() === 'granted' } : undefined;
      const r = await api.createOrder({ product: productId, diagnosticId: quiz.sessionId, answers: quiz.answers, links, contact: { email }, turnstileToken: human.token, purchaseChoice });
      const status = r.status === 'aguardando_informacoes' ? 'aguardando_informacoes' : 'aguardando_pagamento';
      const checkoutUrl = safeCheckoutUrl(r.checkoutUrl, r.orderId, r.accessToken);
      const localOrder = { id: r.orderId, accessToken: r.accessToken, access: r.access, checkoutUrl, product: productId, environment: APP_ENV, diagnosticId: quiz.sessionId, answers: quiz.answers, links, status, createdAt: new Date().toISOString(), purchaseConsent: r.purchaseConsent } as const;
      const saved = saveOrder(localOrder);
      if (!saved) {
        setBusy(false);
        setError('Não foi possível guardar o acesso ao pedido neste navegador. Nenhum pagamento foi iniciado. Ative o armazenamento local e tente novamente.');
        return;
      }
      // A preference withdrawn while the order request was in flight is sent to
      // the server before the user can proceed. On network failure the pending
      // marker/notice remains; no false claim that revocation succeeded.
      if (r.purchaseConsent === 'granted' && optInWithdrawn.current) {
        try { await revokePurchaseForOrder(localOrder); }
        catch {
          // Normal network failure leaves a persisted pending marker; the order
          // page blocks opening payment until server confirms. If storage also
          // failed, keep the user here rather than showing the pending checkout.
          if (!getOrder(localOrder.id)?.purchaseRevocationPending) {
            setWithdrawalNotSaved(true);
            setBusy(false);
            return;
          }
        }
      }
      // Stay on the order; payment is a deliberate new-tab link from that page.
      navigate('/pedido/' + encodeURIComponent(r.orderId));
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'erro';
      setError(free ? msg : `Não foi possível iniciar o pagamento agora (${msg}). Nada foi cobrado. Tente novamente em instantes.`);
      if (needsHuman) human.reset();
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl px-4 pt-8 sm:px-6 sm:pt-12">
      <Link to="/planos" className="mb-6 inline-flex items-center gap-1.5 text-sm font-semibold text-ink-soft hover:text-ink">
        <ArrowLeft className="h-4 w-4" aria-hidden /> Voltar aos planos
      </Link>
      {IS_DEMO && (
        <div className="mb-6 rounded-2xl border-2 border-dashed border-warn bg-warn-50 p-5 text-center" role="note">
          <FlaskConical className="mx-auto h-7 w-7 text-warn-700" aria-hidden />
          <p className="mt-2 text-lg font-extrabold uppercase tracking-wide text-warn-700">Demonstração — nenhum pagamento será cobrado</p>
          <p className="mt-1 text-sm text-warn-700">Esta versão simula o fluxo no seu navegador. Não há cobrança, pagamento nem envio de dados.</p>
        </div>
      )}
      <div className="grid gap-4 md:grid-cols-[1fr_300px]">
        <Card className="p-6">
          <h1 className="text-2xl font-bold">{product.name}</h1>
          <p className="mt-1 text-ink-soft">{product.tagline}</p>
          <h2 className="mt-6 font-bold">{free || specialist ? 'Como funciona' : 'Seu PDF em 3 etapas'}</h2>
          <ol className="mt-2 space-y-2 text-sm">
            {steps.map((s, i) => (
              <li key={s} className="flex gap-3">
                <span className="tabular grid h-6 w-6 shrink-0 place-items-center rounded-full bg-brand-50 text-xs font-bold text-brand-700">{i + 1}</span>
                <span>{s}</span>
              </li>
            ))}
          </ol>
        </Card>
        <Card className="flex flex-col p-6">
          <p className="text-sm text-ink-soft">{free ? 'Valor hoje' : 'Valor'}</p>
          <p className="tabular text-3xl font-extrabold">{product.price}</p>
          <p className="text-xs text-ink-mute">{product.priceNote}</p>
          <ul className="mt-4 space-y-1.5 text-sm">
            {product.features.slice(0, 3).map((f) => (
              <li key={f} className="flex gap-2"><Check className="mt-0.5 h-4 w-4 shrink-0 text-ok" aria-hidden />{f}</li>
            ))}
          </ul>
          {!IS_DEMO && (
            <div className="mt-4">
              <label htmlFor="email" className="label">E-mail do pedido</label>
              <input id="email" type="email" autoComplete="email" className="input" value={email} onChange={(e) => setEmail(e.target.value)} />
              <p className="mt-1 text-xs text-ink-mute">Usado para identificar o pedido e oferecer suporte. Não é enviado à IA. O acesso ficará salvo neste navegador.</p>
            </div>
          )}
          {optionalPurchaseMeasurement && <fieldset className="mt-4 rounded-lg border border-line p-3 text-sm leading-relaxed text-ink-soft">
            <legend className="px-1 font-semibold text-ink">Publicidade (opcional)</legend>
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={purchaseOptIn} disabled={busy} onChange={(e) => { optInWithdrawn.current = !e.target.checked; setPurchaseOptIn(e.target.checked); }} />
              Autorizo a QVN Ads a informar à Meta, pela API de Conversões, a confirmação e o valor desta compra para medir anúncios, usando um identificador opaco e, se já autorizados neste site, os identificadores de cookies da Meta.
            </label>
            <p className="mt-2">Não enviamos seu e-mail, telefone ou respostas do diagnóstico para essa medição. Não marcar esta opção não altera o preço, a compra, o pagamento nem o acesso. A autorização pode ser retirada a qualquer momento em Meus pedidos ou nas preferências de cookies. O repasse é feito apenas quando o pagamento é confirmado e a autorização continua válida no servidor.</p>
          </fieldset>}
          {needsHuman && <div ref={human.ref} className="mt-4 min-h-[65px]" />}
          {!IS_DEMO && <div className="mt-5 text-xs leading-relaxed text-ink-soft">
            <p>Fornecedor: QVN Ads — CNPJ 31.535.502/0001-40.</p>
            <p className="mt-1">Antes de continuar, leia os <Link to="/termos" target="_blank" rel="noopener" className="font-semibold text-brand hover:underline">Termos de uso</Link> e o <Link to="/privacidade" target="_blank" rel="noopener" className="font-semibold text-brand hover:underline">Aviso de privacidade</Link>.</p>
            <p className="mt-1">Dúvidas ou reembolso: <SupportLink />.</p>
          </div>}
          <div className="mt-6 flex-1" />
          {error && <p role="alert" className="mb-3 text-sm text-bad-700">{error}</p>}
          <Button size="lg" className="h-auto w-full py-3" onClick={start} disabled={busy}>
            {IS_DEMO ? 'Simular pedido (demonstração)' : free ? (busy ? 'Liberando seu plano…' : 'Gerar meu plano grátis') : <><Lock className="h-4 w-4" aria-hidden /> Ir para o pagamento</>}
          </Button>
        </Card>
      </div>
    </div>
  );
}
