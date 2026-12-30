import { AlertTriangle, CheckCircle2, Download, FlaskConical, Loader2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Deepening } from '../components/Deepening';
import { PlanView } from '../components/PlanView';
import { Button, Card, LinkButton } from '../components/ui';
import { SupportLink } from '../components/SupportLink';
import { IS_FREE, SUPPORT_CONTACT } from '../config/env';
import type { Answers, MetricsInput } from '../domain/types';
import { track } from '../lib/analytics';
import { api } from '../lib/api';
import { buildAll, businessLabel, pdfMeta } from '../lib/planBuilder';
import { getOrder, saveOrder, type LocalOrder } from '../lib/storage';
import { canOpenPayment, canStartCheckout, safeCheckoutUrl } from '../lib/checkoutRecovery';
import { revokePurchaseForOrder, PURCHASE_CONSENT_UPDATE } from '../lib/purchaseConsentClient';
import { buildPlanDocument } from '../pdf/planDocument';
import { downloadPdf } from '../pdf/renderBrowser';

const STATUS_TEXT: Record<LocalOrder['status'], string> = {
  aguardando_pagamento: 'Aguardando confirmação do pagamento',
  aguardando_informacoes: 'Pagamento confirmado',
  gerando: 'Preparando seu PDF',
  concluido: 'Plano pronto',
  falha: 'Não foi possível gerar o plano',
};

export default function Order() {
  const { id = '' } = useParams();
  const [order, setOrder] = useState<LocalOrder | undefined>(() => getOrder(id));
  const [serverMsg, setServerMsg] = useState<string>();
  const [outcome, setOutcome] = useState<'recusado' | 'reembolsado'>();
  const [downloadUrl, setDownloadUrl] = useState<string>();
  const [serverChecked, setServerChecked] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  useEffect(() => {
    if (order?.status === 'gerando' || order?.status === 'concluido') window.scrollTo(0, 0);
  }, [order?.status]);
  const [refusals, setRefusals] = useState(-1);
  const [revoking, setRevoking] = useState(false);
  const [consentError, setConsentError] = useState<string>();
  useEffect(() => {
    const refresh = () => { const latest = getOrder(id); if (latest) setOrder(latest); };
    window.addEventListener(PURCHASE_CONSENT_UPDATE, refresh);
    return () => window.removeEventListener(PURCHASE_CONSENT_UPDATE, refresh);
  }, [id]);
  const update = (patch: Partial<LocalOrder>) =>
    setOrder((o) => {
      if (!o) return o;
      const n = { ...o, ...patch };
      saveOrder(n);
      return getOrder(n.id) ?? n;
    });

  // Produção: o estado vem do servidor (único lugar que confirma pagamento).
  useEffect(() => {
    if (!order || order.environment === 'demo' || !order.accessToken) return;
    let stop = false;
    const poll = async () => {
      try {
        const s = await api.status(order.id, order.accessToken!);
        if (stop) return;
        update({ status: s.status as LocalOrder['status'], purchaseConsent: s.purchaseConsent });
        setServerMsg(s.message);
        setOutcome(s.outcome);
        setServerChecked(true);
        setRefusals(s.refusals);
        setDownloadUrl(s.downloadUrl);
        if (s.status !== 'falha' && (s.status !== 'concluido' || !s.downloadUrl)) window.setTimeout(poll, 5000);
      } catch {
        if (!stop) { setServerChecked(false); window.setTimeout(poll, 10000); }
      }
    };
    poll();
    return () => {
      stop = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order?.id]);

  const built = useMemo(() => {
    if (!order || order.status !== 'concluido' || order.environment !== 'demo') return null;
    const answers: Answers = { ...order.answers, ...(order.deepening ?? {}) };
    return { answers, ...buildAll({ id: order.diagnosticId, environment: 'demo', answers, metrics: order.metrics, links: order.links, hasDeepening: !!order.deepening && Object.keys(order.deepening).length > 0, createdAt: order.createdAt }) };
  }, [order]);

  useEffect(() => {
    if (built) track('geracao_concluida', { mode: 'deterministico' });
  }, [built]);

  if (!order) {
    return (
      <div className="mx-auto max-w-lg px-4 py-16 text-center sm:px-6">
        <h1 className="text-2xl font-bold">Pedido não encontrado neste navegador</h1>
        <p className="mt-2 text-ink-soft">
          O acesso ao pedido fica salvo no navegador e no aparelho em que ele foi feito. Abra por lá para acompanhar e baixar o plano.
          {' '}Suporte: <SupportLink />.
        </p>
        <LinkButton to="/meus-pedidos" className="mt-6">Ver meus pedidos</LinkButton>
      </div>
    );
  }

  const submitDeepening = async (deepening: Answers, metrics?: MetricsInput) => {
    if (submitting) return;
    setSubmitting(true);
    track('aprofundamento_concluido', { mode: Object.keys(deepening).length || metrics ? 'com_contexto' : 'sem_contexto' });
    if (order.environment === 'demo') {
      update({ deepening, metrics, status: 'gerando' });
      // Demonstração: geração determinística local, sem IA. Pequena pausa só para a transição de estado.
      window.setTimeout(() => { update({ status: 'concluido' }); setSubmitting(false); }, 600);
      return;
    }
    try {
      await api.deepening(order.id, order.accessToken!, deepening, metrics);
      update({ status: 'gerando' });
    } catch (e) {
      setServerMsg(e instanceof Error ? e.message : 'Erro ao enviar as informações.');
    } finally {
      setSubmitting(false);
    }
  };

  const isSpecialist = order.product === 'especialista';
  const isFreeOrder = order.access === 'gratuito' || (!order.access && IS_FREE && !isSpecialist);
  const checkoutUrl = safeCheckoutUrl(order.checkoutUrl, order.id, order.accessToken);
  const canPay = serverChecked && canOpenPayment(order.status, outcome, serverMsg);
  const freshAttempt = canStartCheckout(order, refusals);
  const refusal = outcome === 'recusado' && canPay && freshAttempt;
  const withdrawalPending = order.purchaseRevocationPending || revoking || (!!consentError && order.purchaseConsent === 'granted');
  const paymentLink = order.environment !== 'demo' && canPay && freshAttempt && !withdrawalPending && checkoutUrl
    ? (
      <div className="mt-4">
        <a href={checkoutUrl} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
          className="inline-flex h-11 items-center justify-center rounded-xl bg-brand px-4 font-semibold text-white"
          onClick={(event) => {
            const stored = getOrder(order.id);
            if (!stored || stored.purchaseRevocationPending || withdrawalPending || !canStartCheckout(stored, refusals)) {
              event.preventDefault();
              setOrder(stored ?? order);
              return;
            }
            const attempt = { ...stored, checkoutOpenedAt: new Date().toISOString(), checkoutAttemptRevision: refusals };
            if (!saveOrder(attempt)) {
              event.preventDefault();
              setServerMsg('Não foi possível guardar esta tentativa. Não pague por outro link; procure o suporte.');
              return;
            }
            setOrder(attempt);
          }}>
          {refusal ? 'Tentar pagamento no mesmo pedido' : 'Abrir pagamento na Cakto'}
        </a>
        <p className="mt-3 text-sm text-ink-soft">O pagamento abrirá em outra aba. Use o mesmo e-mail informado no pedido. Volte a esta tela para continuar. Se já pagou, não pague novamente; aguarde a confirmação.</p>
        {!isSpecialist && <p className="mt-2 text-sm font-semibold text-ink">Total à vista: R$ 68,89 (R$ 67,90 + R$ 0,99 de taxa). Parcelamento e encargos são informados no checkout.</p>}
      </div>
    ) : null;

  return (
    <div className="mx-auto max-w-3xl px-4 pt-4 sm:px-6 sm:pt-8">
      {order.environment === 'demo' && (
        <div className="mb-6 flex items-start gap-3 rounded-2xl border-2 border-dashed border-warn bg-warn-50 p-4 text-sm text-warn-700" role="note">
          <FlaskConical className="h-5 w-5 shrink-0" aria-hidden />
          <p>
            <strong>Demonstração.</strong> Nenhum pagamento foi feito e nada foi enviado. O plano desta tela é gerado no seu navegador pelas regras do sistema, <strong>sem IA</strong>.
          </p>
        </div>
      )}
      <p className="text-xs font-bold uppercase tracking-wider text-brand">Pedido {order.id}</p>
      <h1 className="mt-1 text-2xl font-extrabold tracking-tight sm:text-3xl">{isSpecialist ? 'Diagnóstico com Especialista' : 'Plano de Ação do Tráfego'}</h1>
      <p className="mt-2 flex items-center gap-2 font-semibold" role="status">
        {order.status === 'gerando' && <Loader2 className="h-4 w-4 animate-spin text-brand" aria-hidden />}
        {['aguardando_informacoes', 'concluido'].includes(order.status) && <CheckCircle2 className="h-4 w-4 text-ok" aria-hidden />}
        {(order.status === 'falha' || outcome === 'recusado') && <AlertTriangle className="h-4 w-4 text-bad" aria-hidden />}
        {outcome === 'reembolsado' ? 'Pedido reembolsado' : refusal ? 'Pagamento não aprovado' : order.status === 'aguardando_informacoes' && isFreeOrder ? 'Plano liberado' : STATUS_TEXT[order.status]}
      </p>
      {serverMsg && outcome !== 'reembolsado' && !(outcome === 'recusado' && !freshAttempt && canPay) && <p className="mt-1 text-sm text-ink-soft">{serverMsg}</p>}
      {order.status !== 'falha' && !isSpecialist && (
        <ol aria-label="Etapas do pedido" className="mt-3 grid grid-cols-3 gap-2 text-xs">
          {[isFreeOrder ? 'Acesso' : 'Pagamento', 'Seu plano', 'PDF'].map((label, index) => {
            const stage = order.status === 'aguardando_pagamento' ? 0 : order.status === 'concluido' ? 2 : 1;
            return <li key={label} aria-current={stage === index ? 'step' : undefined} className={`rounded-lg border p-2 text-center font-semibold ${index <= stage ? 'border-brand bg-brand-50 text-brand-700' : 'border-line text-ink-soft'}`}>{index < stage ? '✓' : index + 1}. {label}</li>;
          })}
        </ol>
      )}

      <div className="mt-4 space-y-4">
        {order.status === 'aguardando_pagamento' && refusal && (
          <Card className="border-bad p-6">
            <p className="font-bold">O pagamento não foi aprovado e nada foi cobrado.</p>
            <p className="mt-1 text-ink-soft">Você pode tentar de novo, com outra forma de pagamento se preferir. Seu diagnóstico continua salvo.</p>
            {paymentLink ?? <p className="mt-3 text-sm text-ink-soft">{withdrawalPending ? 'Aguarde a confirmação da retirada de autorização antes de iniciar outro pagamento. O consentimento não é obrigatório.' : 'Se não aparecer a opção de pagamento, procure o suporte com o número deste pedido. Não crie outro pedido para tentar pagar de novo.'}</p>}
          </Card>
        )}

        {order.status === 'aguardando_pagamento' && !refusal && (
          <Card className="p-6">
            <p className="text-ink-soft">
              {order.environment === 'demo'
                ? 'Na versão real, esta tela espera a confirmação enviada pela plataforma de pagamento.'
                : 'Assim que a plataforma de pagamento confirmar, esta página atualiza sozinha. Isso costuma levar alguns instantes; pagamentos por boleto podem demorar mais.'}
            </p>
            {paymentLink}
            {order.environment !== 'demo' && !paymentLink && <p className="mt-3 text-sm text-ink-soft">{withdrawalPending ? 'Aguarde a confirmação da retirada de autorização antes de abrir o pagamento. Você poderá comprar sem autorizar publicidade.' : !serverChecked ? 'Verificando o pedido antes de liberar o pagamento...' : canPay && !freshAttempt ? 'O pagamento já foi aberto. Volte à aba da Cakto para continuar e aguarde a confirmação. Se a aba foi fechada, procure o suporte com seu número de pedido. Não faça outro pagamento enquanto este estiver pendente.' : 'Não foi possível disponibilizar o link seguro de pagamento. Procure o suporte com o número deste pedido. Não pague por outro link.'}</p>}
            {order.environment === 'demo' && (
              <Button
                className="mt-4"
                onClick={() => {
                  track('pagamento_confirmado', { plan: order.product, source: 'demo' });
                  update({ status: 'aguardando_informacoes' });
                }}
              >
                Simular confirmação de pagamento (demonstração)
              </Button>
            )}
          </Card>
        )}

        {order.status === 'aguardando_informacoes' &&
          (isSpecialist ? (
            <Card className="p-6">
              <p>Na versão real, o próximo passo é o contato de Robson pelo WhatsApp para combinar o envio dos materiais. Nesta demonstração, nenhuma mensagem é enviada.</p>
            </Card>
          ) : (
            <Deepening answers={order.answers} onSubmit={submitDeepening} busy={submitting} />
          ))}

        {order.status === 'gerando' && (
          <Card className="p-6 text-center">
            <Loader2 className="mx-auto h-9 w-9 animate-spin text-brand" aria-hidden />
            <h2 className="mt-4 text-xl font-bold">Estamos preparando seu PDF</h2>
            <p className="mt-2 text-sm text-ink-soft">Seu pedido foi recebido. Vamos montar e conferir o arquivo antes de liberar o download.</p>
            <p className="mt-3 text-sm text-ink-soft">Em processamento. O tempo pode variar.</p>
            <p className="mt-2 text-xs text-ink-soft">Você pode sair desta tela e voltar em Meus pedidos, neste navegador. Não é necessário pagar novamente.</p>
          </Card>
        )}

        {order.status === 'falha' && outcome === 'reembolsado' && (
          <Card className="p-6">
            <p className="font-bold">O valor deste pedido foi devolvido.</p>
            <p className="mt-1 text-ink-soft">O reembolso foi registrado pela plataforma de pagamento, e o acesso ao plano e ao PDF foi encerrado. O prazo para o dinheiro aparecer depende da forma de pagamento.{' '}Dúvidas: <SupportLink />.</p>
          </Card>
        )}

        {order.status === 'falha' && outcome !== 'reembolsado' && (
          <Card className="border-bad p-6">
            <p className="font-bold">Não conseguimos gerar seu plano com a qualidade exigida.</p>
            <p className="mt-1 text-ink-soft">Seu pedido continua registrado e será tratado pela equipe. Nenhuma cobrança adicional será feita. Suporte: <SupportLink />.</p>
          </Card>
        )}

        {order.status === 'concluido' && !built && !(serverChecked && downloadUrl) && outcome !== 'reembolsado' && (
          <Card className="p-5 text-sm text-ink-soft">Verificando o acesso seguro ao PDF. Se o botão não aparecer, volte pelo mesmo navegador ou fale com o <SupportLink />.</Card>
        )}
        {order.status === 'concluido' && outcome !== 'reembolsado' && (built || (serverChecked && downloadUrl)) && (
          <>
            <Card className="border-brand p-5 text-center sm:p-8">
              <div>
                <CheckCircle2 className="mx-auto mb-3 h-10 w-10 text-ok" aria-hidden /><h2 className="text-2xl font-bold">Seu PDF está pronto!</h2>
                <p className="text-sm text-ink-soft">{built ? 'PDF gerado agora no seu navegador (demonstração).' : 'Baixe e guarde uma cópia do seu plano. O link é pessoal e expira.'}</p>
              </div>
              {built ? (
                <Button size="lg" className="mt-5 w-full max-w-md"
                  onClick={async () => {
                    track('download', { mode: 'demo' });
                    await downloadPdf(
                      buildPlanDocument(built.plan, pdfMeta(built.d, built.answers, { sampleLabel: 'DEMONSTRAÇÃO — sem pagamento e sem IA', support: SUPPORT_CONTACT })),
                      `plano-de-acao-${businessLabel(built.answers).slice(0, 30).replace(/[^\p{L}\p{N}]+/gu, '-').toLowerCase()}.pdf`,
                    );
                  }}
                >
                  <Download className="h-4 w-4" aria-hidden /> Baixar meu PDF
                </Button>
              ) : (
                <a className="mt-5 inline-flex min-h-[52px] w-full max-w-md items-center justify-center gap-2 rounded-xl bg-brand px-4 font-semibold text-white" href={downloadUrl} onClick={() => track('download', { mode: 'producao' })}>
                  <Download className="h-4 w-4" aria-hidden /> Baixar meu PDF
                </a>
              )}
              <Link to="/meus-pedidos" className="mt-4 block text-sm font-semibold text-brand hover:underline">Meus pedidos</Link>
              <p className="mt-2 text-sm text-ink-soft">Precisa de ajuda? <SupportLink /></p>
            </Card>
          </>
        )}
        {order.status === 'concluido' && (built || (serverChecked && downloadUrl)) ? <p className="text-sm text-ink-soft">Guarde seu PDF e mantenha os dados deste navegador salvos para recuperar o pedido.</p> : <p className="mt-3 text-sm text-ink-soft">Você pode voltar pela seção <Link to="/meus-pedidos" className="font-semibold text-brand hover:underline">Meus pedidos</Link> neste navegador. Mantenha os dados do site salvos.{' '}Suporte: <SupportLink />.</p>}
        {order.environment !== 'demo' && order.purchaseConsent && <div className="border-t border-line pt-4 text-sm leading-relaxed text-ink-soft">
          <p className="font-semibold text-ink">Autorização opcional de medição desta compra</p>
          <p className="mt-1">{order.purchaseConsent === 'granted' ? withdrawalPending ? 'Retirada aguardando confirmação do servidor. O pagamento poderá ser iniciado sem medição após a confirmação da retirada.' : 'Autorizada. Pode ser retirada sem alterar seu pedido ou acesso.' : order.purchaseConsent === 'revoked' ? 'Retirada registrada no servidor. Eventos já enviados antes da retirada não podem ser recolhidos automaticamente.' : 'Não autorizada. Isso não altera seu pedido ou acesso.'}</p>
          {order.purchaseConsent === 'granted' && <Button variant="ghost" className="mt-1 h-auto min-h-11 px-1 text-sm" disabled={revoking} onClick={async () => {
            setRevoking(true);
            setConsentError(undefined);
            try {
              const state = await revokePurchaseForOrder(order);
              update({ purchaseConsent: state, purchaseRevocationPending: false });
            } catch {
              setConsentError('Não foi possível confirmar a retirada. Tente novamente ou contate o suporte. A opção não é obrigatória para comprar.');
            } finally { setRevoking(false); }
          }}>{revoking ? 'Confirmando retirada...' : 'Retirar autorização de medição'}</Button>}
          {consentError && <p role="alert" className="mt-2 text-bad-700">{consentError}</p>}
        </div>}
        {order.status === 'concluido' && outcome !== 'reembolsado' && (built || (serverChecked && downloadUrl)) && (
          <>
            {built && <PlanView plan={built.plan} />}
            <Feedback order={order} onSave={(feedback) => update({ feedback })} />
            <p className="text-sm text-ink-soft">
              Quer uma leitura humana do seu caso?{' '}
              <Link className="font-semibold text-brand hover:underline" to="/diagnostico-especialista" onClick={() => track('interesse_especialista', { source: 'pedido' })}>
                Conheça o Diagnóstico com Especialista
              </Link>
              .
            </p>
          </>
        )}
      </div>
    </div>
  );
}

const SCALE5 = [
  { id: '1', label: '1' },
  { id: '2', label: '2' },
  { id: '3', label: '3' },
  { id: '4', label: '4' },
  { id: '5', label: '5' },
];

function Feedback({ order, onSave }: { order: LocalOrder; onSave: (f: LocalOrder['feedback']) => void }) {
  const [clarity, setClarity] = useState(order.feedback?.clarity);
  const [specificity, setSpecificity] = useState(order.feedback?.specificity);
  const [sent, setSent] = useState(!!order.feedback?.clarity);
  if (sent) return <p className="text-sm text-[#067647]">Obrigado pela avaliação.</p>;
  return (
    <Card className="p-5">
      <p className="font-bold">Sua opinião sobre o plano</p>
      <fieldset className="mt-3">
        <legend className="label">Você sabe qual ação executar primeiro?</legend>
        <div role="radiogroup" className="flex flex-wrap gap-2">
          {[{ id: 'sim', label: 'Sim' }, { id: 'mais_ou_menos', label: 'Mais ou menos' }, { id: 'nao', label: 'Não' }].map((o) => (
            <label key={o.id} className={`cursor-pointer rounded-xl border px-4 py-2 text-sm font-semibold focus-within:ring-2 focus-within:ring-brand ${clarity === o.id ? 'border-brand bg-brand-50 text-brand-700' : 'border-line'}`}>
              <input type="radio" name="clarity" className="sr-only" checked={clarity === o.id} onChange={() => setClarity(o.id)} />
              {o.label}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="mt-3">
        <legend className="label">O quanto este plano foi específico para o seu negócio? (1 = genérico, 5 = muito específico)</legend>
        <div role="radiogroup" className="flex flex-wrap gap-2">
          {SCALE5.map((o) => (
            <label key={o.id} className={`tabular cursor-pointer rounded-xl border px-4 py-2 text-sm font-semibold focus-within:ring-2 focus-within:ring-brand ${specificity === o.id ? 'border-brand bg-brand-50 text-brand-700' : 'border-line'}`}>
              <input type="radio" name="specificity" className="sr-only" checked={specificity === o.id} onChange={() => setSpecificity(o.id)} />
              {o.label}
            </label>
          ))}
        </div>
      </fieldset>
      <Button
        className="mt-4"
        disabled={!clarity || !specificity}
        onClick={() => {
          track('avaliacao_utilidade', { clarity: clarity!, specificity: Number(specificity) });
          onSave({ clarity, specificity });
          setSent(true);
        }}
      >
        Enviar avaliação
      </Button>
    </Card>
  );
}
