/**
 * Testes PostgreSQL reais da unicidade Mercado Pago (migration 234).
 *
 * Registrados e não executados nesta entrega.
 * Dependem do schema real do Hub e da migration 234 aplicada em homologação.
 * Não criar cluster, banco temporário nem infraestrutura adicional.
 *
 * Execução futura, somente com autorização:
 *   HUB_RECEBE_PG_IT=1 HUB_RECEBE_PG_URL=<schema real do Hub> \
 *     npx jest --config jest.config.ts src/modules/hub/recebe/__tests__/recebeMercadoPagoUniqueness.pg.integration.test.ts
 */
describe.skip('PostgreSQL real — unicidade Mercado Pago (não executado nesta entrega)', () => {
  it('índice único parcial recusa o mesmo mp_user_id em clínicas diferentes', () => {
    throw new Error('Pendente de homologação no PostgreSQL real do Hub.');
  });

  it('callbacks concorrentes na RPC 234 não persistem credencial da clínica perdedora', () => {
    throw new Error('Pendente de homologação no PostgreSQL real do Hub.');
  });

  it('grants da RPC permanecem restritos a service_role', () => {
    throw new Error('Pendente de homologação no PostgreSQL real do Hub.');
  });
});
