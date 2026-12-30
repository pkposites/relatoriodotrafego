import { Link } from 'react-router-dom';
import { Card, LinkButton } from '../components/ui';
import { loadOrders } from '../lib/storage';
import { APP_ENV } from '../config/env';
import { SupportLink } from '../components/SupportLink';

export default function MyOrders() {
  const orders = loadOrders().filter((order) => order.environment === APP_ENV)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (
    <div className="mx-auto max-w-3xl px-4 pt-8 sm:px-6 sm:pt-12">
      <h1 className="text-3xl font-extrabold tracking-tight">Meus pedidos</h1>
      <p className="mt-3 text-ink-soft">Pedidos guardados neste navegador. Abra o pedido para consultar a situação atual e, quando disponível, baixar o plano.</p>
      <div className="mt-6 space-y-3">
        {orders.length === 0 ? (
          <Card className="p-6">
            <p>Nenhum pedido salvo neste navegador.</p>
            <LinkButton to="/diagnostico" className="mt-4">Fazer diagnóstico</LinkButton>
          </Card>
        ) : orders.map((order) => (
          <Card key={order.id} className="flex flex-col justify-between gap-3 p-5 sm:flex-row sm:items-center">
            <div>
              <p className="font-bold">{order.product === 'especialista' ? 'Diagnóstico com Especialista' : 'Plano de Ação do Tráfego'}</p>
              <p className="mt-1 text-sm text-ink-soft">{new Date(order.createdAt).toLocaleDateString('pt-BR')} · Pedido {order.id}</p>
            </div>
            <Link className="inline-flex min-h-11 items-center justify-center rounded-xl bg-brand px-4 font-semibold text-white" to={'/pedido/' + encodeURIComponent(order.id)}>{order.status === 'concluido' ? 'Ver meu PDF' : order.status === 'aguardando_informacoes' ? 'Completar meu plano' : 'Acompanhar pedido'}</Link>
          </Card>
        ))}
      </div>
      <p className="mt-6 text-sm text-ink-soft">Não há login por e-mail nesta versão. Se você trocar de navegador ou dispositivo, ou apagar os dados do site, não conseguirá recuperar automaticamente o acesso. Guarde seu PDF após baixar e o número do pedido para eventual suporte.{' '}Suporte: <SupportLink />.</p>
    </div>
  );
}
