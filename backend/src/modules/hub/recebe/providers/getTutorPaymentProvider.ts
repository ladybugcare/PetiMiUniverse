import { assertRecebeMercadoPagoUnavailable } from '../recebeMercadoPagoFeatureFlag.js';
import { InfinitePayProvider } from './infinitePayProvider.js';
import type { InfinitePayCheckoutAdapter, TutorPaymentProvider, TutorPaymentProviderId } from './types.js';

export function getTutorPaymentProvider(id: TutorPaymentProviderId = 'infinitepay'): TutorPaymentProvider {
  if (id === 'infinitepay') return new InfinitePayProvider();
  if (id === 'mercadopago') {
    assertRecebeMercadoPagoUnavailable();
  }
  throw new Error(`Provedor não suportado: ${id}`);
}

export function getInfinitePayCheckoutAdapter(): InfinitePayCheckoutAdapter {
  return new InfinitePayProvider();
}
