import { useEffect, useState } from 'react';
import { onConsentChange } from '../lib/metaPixel';
import { pendingPurchaseRevocations, PURCHASE_CONSENT_UPDATE, retryPurchaseRevocations, revokeAllLocalPurchaseConsents } from '../lib/purchaseConsentClient';
import { Button } from './ui';
import { SupportLink } from './SupportLink';

/** Retry authenticated withdrawal when connectivity returns. A pending
 * revocation is visible; accepting cookies never re-grants a purchase choice.
 */
export function PurchaseConsentNotice() {
  const [pending, setPending] = useState(() => pendingPurchaseRevocations().length);
  useEffect(() => {
    const refresh = () => setPending(pendingPurchaseRevocations().length);
    const retry = () => { void retryPurchaseRevocations().then(refresh); };
    const withdraw = () => { void revokeAllLocalPurchaseConsents().then(refresh); };
    const stop = onConsentChange((choice) => { if (choice !== 'granted') withdraw(); });
    const onStorage = (event: StorageEvent) => {
      if (event.key === 'rdt:consent:v1' && event.newValue !== 'granted') withdraw();
      if (event.key === 'rdt:orders:v1') refresh();
    };
    window.addEventListener('online', retry);
    window.addEventListener('storage', onStorage);
    window.addEventListener(PURCHASE_CONSENT_UPDATE, refresh);
    retry();
    return () => {
      stop();
      window.removeEventListener('online', retry);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(PURCHASE_CONSENT_UPDATE, refresh);
    };
  }, []);
  if (!pending) return null;
  return <aside role="status" className="mx-auto mt-2 max-w-6xl rounded-xl border border-warn bg-warn-50 p-3 text-sm text-warn-700">
    A retirada da autorização opcional da compra ainda aguarda confirmação do servidor. Tente novamente ou fale com o <SupportLink />. Não há cobrança ou perda de acesso por recusar publicidade.
    <Button variant="secondary" className="ml-2 mt-2" onClick={() => { void retryPurchaseRevocations().then(setPending); }}>Tentar confirmar retirada</Button>
  </aside>;
}
