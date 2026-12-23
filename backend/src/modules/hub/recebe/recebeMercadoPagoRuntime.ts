import {
  createHttpRecebeMercadoPagoOAuthClient,
  type RecebeMercadoPagoOAuthClient,
} from './recebeMercadoPagoOAuthClient.js';
import { createRecebeMercadoPagoConnectionService } from './recebeMercadoPagoConnectionService.js';
import { createSupabaseRecebeMercadoPagoStore } from './recebeMercadoPagoStore.js';

function lazyHttpOAuthClient(): RecebeMercadoPagoOAuthClient {
  const resolve = () => createHttpRecebeMercadoPagoOAuthClient();
  return {
    exchangeAuthorizationCode: (input) => resolve().exchangeAuthorizationCode(input),
    refreshTokens: (input) => resolve().refreshTokens(input),
    getCurrentUser: (accessToken) => resolve().getCurrentUser(accessToken),
  };
}

export function createDefaultRecebeMercadoPagoConnectionService() {
  return createRecebeMercadoPagoConnectionService({
    store: createSupabaseRecebeMercadoPagoStore(),
    client: lazyHttpOAuthClient(),
  });
}

export function createRecebeMercadoPagoReadService() {
  return createRecebeMercadoPagoConnectionService({
    store: createSupabaseRecebeMercadoPagoStore(),
    client: {
      async exchangeAuthorizationCode() {
        throw new Error('Cliente OAuth HTTP não é necessário nesta operação');
      },
      async refreshTokens() {
        throw new Error('Cliente OAuth HTTP não é necessário nesta operação');
      },
      async getCurrentUser() {
        throw new Error('Cliente OAuth HTTP não é necessário nesta operação');
      },
    },
  });
}
