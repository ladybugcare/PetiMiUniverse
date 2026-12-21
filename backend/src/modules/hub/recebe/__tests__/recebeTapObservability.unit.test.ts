import { scrubSensitive } from '../../../../utils/sentry.js';

describe('InfiniteTap — credenciais na observabilidade', () => {
  it('remove o token do QR e a credencial de retorno das URLs', () => {
    const event = {
      request: {
        url: 'https://hub.petmi.app/hub/recebe/tap/retorno?handoff=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa&rt=credencial-secreta&nsu=123',
      },
      breadcrumbs: [
        { data: { from: '/hub/recebe/tap/token-do-qr-secreto', to: '/hub/recebe/tap/retorno?rt=outra' } },
      ],
    };
    const out = JSON.stringify(scrubSensitive(event));
    expect(out).not.toContain('credencial-secreta');
    expect(out).not.toContain('token-do-qr-secreto');
    expect(out).not.toContain('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    expect(out).not.toContain('outra');
    expect(out).toContain('/hub/recebe/tap/retorno');
    expect(out).toContain('nsu=123');
  });

  it('remove campos sensíveis do corpo e dos cabeçalhos', () => {
    const out = scrubSensitive({
      request: {
        headers: { Authorization: 'Bearer abc', cookie: 'sessao' },
        data: { token: 'token-qr', device_key: 'chave', return_credential: 'rt-valor', merchant_document: '12345678000190' },
      },
    });
    const text = JSON.stringify(out);
    for (const secret of ['Bearer abc', 'sessao', 'token-qr', 'chave', 'rt-valor', '12345678000190']) {
      expect(text).not.toContain(secret);
    }
  });
});
