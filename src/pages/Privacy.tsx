import { useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Card, DemoBanner } from '../components/ui';
import { IS_DEMO, IS_FREE, PURCHASE_CONSENT_ON } from '../config/env';
import { SupportLink } from '../components/SupportLink';
import { PIXEL_ID, setConsent } from '../lib/metaPixel';
import { clearAllLocal, loadOrders } from '../lib/storage';

/** Privacidade e termos: distinguem demonstração, oferta gratuita e compra real. */
export default function Privacy() {
  const { pathname } = useLocation();
  const terms = pathname === '/termos';
  const [cleared, setCleared] = useState(false);

  return (
    <div className="mx-auto max-w-2xl px-4 pt-8 sm:px-6 sm:pt-12">
      <h1 className="text-3xl font-extrabold tracking-tight">{terms ? 'Termos de uso' : 'Aviso de privacidade'}</h1>
      {IS_DEMO && <div className="mt-4"><DemoBanner>Esta é a versão de demonstração. Não há cobrança nem entrega real.</DemoBanner></div>}

      {terms ? (
        <Card className="mt-6 space-y-3 p-6 text-sm text-ink-soft">
          {!IS_DEMO && <Provider title="Quem oferece o serviço" />}
          <p>O Relatório do Tráfego é uma ferramenta independente, sem vínculo com Meta ou Google.</p>
          <section>
            <h2 className="font-bold text-ink">O que você recebe</h2>
            <p className="mt-1">O diagnóstico gratuito e o Plano de Ação do Tráfego partem das informações que você fornece. O plano apresenta até três prioridades, ações práticas e um roteiro de sete dias, gerado automaticamente em PDF, sem análise humana individual. Não acessamos suas contas de anúncio, sites ou criativos. Não é uma auditoria técnica nem garante vendas, lucro, economia ou retorno sobre investimento.</p>
          </section>
          {IS_DEMO ? <p><strong>Na demonstração não há cobrança</strong>: pagamentos e entregas são simulados e rotulados como tal.</p> : <>
            <section>
              <h2 className="font-bold text-ink">Preço e contratação</h2>
              <p className="mt-1">{IS_FREE ? 'O Plano de Ação do Tráfego está gratuito por tempo limitado, com limite de um por e-mail por dia e quantidade máxima diária. Nenhuma cobrança é feita durante a oferta. Quando as vendas voltarem a ser habilitadas, o preço será informado antes da contratação.' : 'O Plano de Ação do Tráfego custa R$ 67,90, em pagamento único, sem renovação automática.'} O diagnóstico básico permanece gratuito.</p>
              <p className="mt-2">{IS_FREE ? 'Preço previsto após a oferta gratuita: R$ 67,90. ' : ''}A taxa atual da Cakto é de R$ 0,99; o total à vista é R$ 68,89. As condições e o total de eventual parcelamento são informados no checkout da Cakto antes da confirmação. Serviços de especialista e consultoria são separados, com escopo e preço próprios informados antes da contratação.</p>
            </section>
            <section>
              <h2 className="font-bold text-ink">Entrega e acesso</h2>
              <p className="mt-1">Após a confirmação do pagamento pela Cakto (quando aplicável) e o preenchimento das informações necessárias, o sistema gera o plano automaticamente, normalmente em alguns minutos. Acompanhe a entrega em Meus pedidos, no mesmo navegador e dispositivo em que o pedido foi feito. Baixe e guarde o PDF. Não há recuperação automática em outro dispositivo ou por e-mail.</p>
              <p className="mt-2">Se a geração ou entrega falhar, fale pelo <SupportLink /> com o número do pedido. A equipe verificará e resolverá a falha sem cobrança adicional.</p>
            </section>
            <section>
              <h2 className="font-bold text-ink">Arrependimento, cancelamento e reembolso</h2>
              <p className="mt-1">Você pode desistir da contratação em até sete dias, contados da contratação ou do recebimento do serviço, conforme o art. 49 do Código de Defesa do Consumidor. O direito também vale para quem já acessou o material, sem custo ou penalidade. Solicite pelo <SupportLink /> ou pelo <a href="https://reembolso.cakto.com.br" target="_blank" rel="noopener noreferrer" className="font-semibold text-brand hover:underline">canal oficial de reembolso da Cakto</a>. Confirmaremos imediatamente o recebimento da solicitação e providenciaremos a devolução integral dos valores pagos, pelo meio de pagamento aplicável. Nenhuma condição destes termos limita outros direitos legais do consumidor.</p>
            </section>
            <section>
              <h2 className="font-bold text-ink">Atendimento</h2>
              <p className="mt-1">Dúvidas, falhas, cancelamentos e solicitações de reembolso podem ser encaminhados pelo <SupportLink />. Confirmaremos imediatamente o recebimento e enviaremos resposta em até cinco dias, sem prejuízo das obrigações específicas de reembolso.</p>
            </section>
          </>}
        </Card>
      ) : IS_DEMO ? (
        <Card className="mt-6 space-y-4 p-6 text-sm text-ink-soft">
          <section>
            <h2 className="font-bold text-ink">Nesta demonstração</h2>
            <p className="mt-1">Respostas, números e formulários ficam salvos apenas no armazenamento local do seu navegador. Nada é enviado a servidores ou à IA. Eventos de uso (como “resultado visto”) também ficam só no navegador e não incluem suas respostas.</p>
          </section>
          <PixelSection />
          <ClearLocal cleared={cleared} onClear={() => { clearAllLocal(); setCleared(true); }} />
        </Card>
      ) : (
        <Card className="mt-6 space-y-4 p-6 text-sm text-ink-soft">
          <Provider title="Controlador e contato" />
          <section>
            <h2 className="font-bold text-ink">O que coletamos e para quê</h2>
            <ul className="mt-1 list-disc space-y-1 pl-5">
              <li>Respostas e números de marketing: para calcular o diagnóstico e gerar o plano solicitado. O navegador guarda o progresso e o acesso aos pedidos. O diagnóstico não exige nome, telefone ou e-mail. No primeiro registro do diagnóstico, as respostas são conferidas no servidor, sem permanecer nesse registro; dados necessários ao plano são guardados no pedido.</li>
              <li>E-mail no pedido: para identificação, entrega e suporte. Fica separado das respostas e não é enviado à IA. Para prevenção de abuso e controle dos limites, usamos identificadores derivados do e-mail e da conexão (IP).</li>
              <li>O formulário de consultoria registra dados de contato e informações da solicitação neste navegador, sem envio automático. Para encaminhar a solicitação, use o canal de atendimento. Comunicações comerciais opcionais dependem da sua autorização.</li>
              <li>Contadores agregados de uso (ex.: "diagnóstico concluído") para melhorar o produto, sem armazenar respostas ou dados de contato nesses contadores. Dados técnicos também são usados para segurança e funcionamento do serviço.</li>
            </ul>
          </section>
          <section>
            <h2 className="font-bold text-ink">Onde os dados são tratados</h2>
            <ul className="mt-1 list-disc space-y-1 pl-5">
              <li>Netlify: hospedagem, processamento do site, pedidos e arquivos do plano.</li>
              <li>OpenAI: respostas e números do diagnóstico, sem dados de contato do pedido, para redigir o plano.</li>
              <li>Cakto: dados necessários à compra, processamento do pagamento e confirmação. Consulte a <a href="https://www.cakto.com.br/politica-de-privacidade" target="_blank" rel="noopener noreferrer" className="font-semibold text-brand hover:underline">política de privacidade da Cakto</a> e as condições do checkout.</li>
              <li>WhatsApp: canal de suporte, se você optar por entrar em contato.</li>
            </ul>
          </section>
          <p>O tratamento necessário ao diagnóstico, pedido e suporte se relaciona à execução do serviço e às etapas solicitadas pelo usuário. Também podem ser tratados dados necessários ao cumprimento de obrigações legais e à segurança e funcionamento do site. O uso opcional do pixel e da API de Conversões deste site depende do consentimento.</p>
          <p>Esses prestadores podem tratar dados em outros países, observadas as regras da LGPD aplicáveis à transferência internacional.</p>
          <PixelSection />
          {PURCHASE_CONSENT_ON ? <section>
            <h2 className="font-bold text-ink">Autorização opcional de medição da compra</h2>
            <p className="mt-1">A Cakto processa o pagamento e confirma a compra à QVN Ads. Para este produto, a integração própria de Purchase da Cakto fica desligada. Somente se você escolher, antes de criar o pedido, a autorização opcional de medição da compra e o pagamento for confirmado, a QVN Ads informará à Meta o evento Purchase pela API de Conversões do próprio servidor, sem novo evento da Cakto.</p>
            <p className="mt-2">O evento inclui valor, moeda, horário da confirmação e identificadores opacos derivados do pedido. Identificadores de cookies da Meta deste site só são usados se já tiverem sido autorizados. Nenhum nome, e-mail, telefone, documento ou resposta do diagnóstico é enviado para esse evento. Recusar a opção não altera preço, pagamento, entrega ou acesso.</p>
            <p className="mt-2">Você pode retirar a autorização em Meus pedidos, no navegador original, ou nas preferências de cookies. A retirada é confirmada pelo servidor; se houver falha de conexão, será informada e o pagamento não será reaberto pelo site enquanto essa retirada estiver pendente. Eventos já iniciados antes da retirada não podem ser recolhidos automaticamente. Não há envio para compras pendentes, recusadas, sem autorização ou com retirada confirmada antes do envio. Consulte a política da Cakto para o tratamento dos dados de pagamento.</p>
          </section> : <section>
            <h2 className="font-bold text-ink">Medição da compra no checkout externo</h2>
            <p className="mt-1">Quando a venda estiver habilitada, a Cakto possui integração própria de medição com a Meta. Após o pagamento efetivo, a Cakto envia o evento Purchase pelo navegador e servidor, podendo incluir dados de correspondência derivados do e-mail e telefone do comprador (hash). Isso é independente do pixel deste site. A sua escolha de cookies aqui não garante a propagação da escolha para a Cakto; consulte as regras e opções de privacidade do checkout externo. O site não emite outro Purchase.</p>
          </section>}
          <section>
            <h2 className="font-bold text-ink">Retenção, segurança e seus direitos</h2>
            <p className="mt-1">Os dados são mantidos enquanto necessários para entrega, suporte, segurança e obrigações legais; o prazo varia conforme a finalidade. O acesso ao pedido e ao PDF é protegido. Você pode solicitar confirmação do tratamento, acesso, correção, informações de compartilhamento, exclusão quando aplicável e revogação de consentimento pelo <SupportLink />. Limpar os dados locais não apaga os registros mantidos no servidor.</p>
          </section>
          <ClearLocal cleared={cleared} onClear={() => { clearAllLocal(); setCleared(true); }} />
        </Card>
      )}
    </div>
  );
}

function Provider({ title }: { title: string }) {
  return (
    <section>
      <h2 className="font-bold text-ink">{title}</h2>
      <p className="mt-1">Robson de Oliveira Carvalho (QVN Ads), CNPJ 31.535.502/0001-40.</p>
      <p>Endereço comercial: Rua Pera Natal, 271, Casa, Vila Natal, São Paulo/SP, CEP 04863-320.</p>
      <p>Atendimento eletrônico: <SupportLink />.</p>
    </section>
  );
}

function PixelSection() {
  if (!PIXEL_ID) return null;
  return (
    <section>
      <h2 className="font-bold text-ink">Pixel da Meta (anúncios)</h2>
      <p className="mt-1">
        Só com a sua autorização neste site, usamos o pixel da Meta e a API de Conversões para medir nossos anúncios: páginas visitadas e etapas como "diagnóstico concluído". Os dados enviados à Meta podem incluir endereço IP, navegador e identificadores de cookies da Meta. Não incluímos as suas respostas, números de marketing, nome, e-mail ou telefone nos eventos deste site. Você pode mudar a escolha a qualquer momento; recusar cookies opcionais não impede o diagnóstico ou a contratação.
      </p>
      <button type="button" onClick={() => setConsent(null)} className="mt-3 rounded-xl border border-line px-4 py-2 font-semibold text-ink hover:bg-canvas">
        Rever preferências de cookies
      </button>
    </section>
  );
}

function ClearLocal({ cleared, onClear }: { cleared: boolean; onClear: () => void }) {
  const hasOrders = loadOrders().some((order) => order.environment !== 'demo' && !!order.accessToken);
  const [confirmed, setConfirmed] = useState(false);
  return (
    <section className="border-t border-line pt-4">
      <h2 className="font-bold text-ink">Limpar dados deste navegador</h2>
      <p className="mt-1">Remove o progresso do diagnóstico, os dados de pedidos e os eventos guardados aqui. Não cancela pedidos nem apaga registros no servidor.</p>
      {PURCHASE_CONSENT_ON && <p className="mt-2 text-sm text-ink-soft">Se você autorizou a medição de uma compra, retire a autorização em Meus pedidos antes de apagar os dados e confirme a retirada no servidor. Limpar o navegador, por si só, não revoga autorizações no servidor. Se perder o acesso ao pedido, fale com o <SupportLink />.</p>}
      {hasOrders && <label className="mt-3 flex items-start gap-2 text-bad-700"><input type="checkbox" className="mt-1" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> Entendo que vou perder o acesso aos meus pedidos neste navegador e que não há recuperação automática. Já guardei os PDFs que preciso.</label>}
      <button type="button" onClick={onClear} disabled={hasOrders && !confirmed} className="mt-3 rounded-xl border border-line px-4 py-2 font-semibold text-ink hover:bg-canvas disabled:cursor-not-allowed disabled:opacity-50">
        Limpar dados locais
      </button>
      {cleared && <p role="status" className="mt-2 font-semibold text-[#067647]">Dados locais removidos.</p>}
    </section>
  );
}
