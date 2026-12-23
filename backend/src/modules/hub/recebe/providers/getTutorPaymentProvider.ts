import { assertRecebeMercadoPagoChargeEnabled } from '../recebeMercadoPagoFeatureFlag.js';
import { InfinitePayProvider } from './infinitePayProvider.js';
import { MercadoPagoOrdersProvider } from './mercadoPagoOrdersProvider.js';
import type {
  InfinitePayCheckoutAdapter,
  MercadoPagoCheckoutAdapter,
  TutorPaymentProvider,
  TutorPaymentProviderId,
} from './types.js';

export function getTutorPaymentProvider(id: TutorPaymentProviderId = 'infinitepay'): TutorPaymentProvider {
  if (id === 'infinitepay') return new InfinitePayProvider();
  if (id === 'mercadopago') {
    assertRecebeMercadoPagoChargeEnabled();
    return new MercadoPagoOrdersProvider();
  }
  throw new Error(`Provedor não suportado: ${id}`);
}

export function getInfinitePayCheckoutAdapter(): InfinitePayCheckoutAdapter {
  return new InfinitePayProvider();
}

export function getMercadoPagoCheckoutAdapter(): MercadoPagoCheckoutAdapter {
  assertRecebeMercadoPagoChargeEnabled();
  return new MercadoPagoOrdersProvider();
}
