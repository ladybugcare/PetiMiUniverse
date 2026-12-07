import { decryptApiKey, encryptApiKey } from '../recebeSecrets.js';

describe('recebeSecrets', () => {
  beforeAll(() => {
    process.env.HUB_TUTOR_PAYMENT_SECRETS_KEK = 'test-kek-recebe-secrets-32chars-min!!';
    process.env.HUB_TUTOR_PAYMENT_SECRETS_KEK_ID = 'test-v1';
  });

  it('roundtrip AES-GCM com AAD', () => {
    const blob = encryptApiKey({
      apiKey: 'inchk_test_secret_key_abc',
      clinicId: '11111111-1111-4111-8111-111111111111',
      configVersionId: '22222222-2222-4222-8222-222222222222',
      provider: 'infinitepay',
    });
    expect(blob.api_key_last4).toBeTruthy();
    const plain = decryptApiKey(blob);
    expect(plain).toBe('inchk_test_secret_key_abc');
  });

  it('rejeita key sem prefixo', () => {
    expect(() =>
      encryptApiKey({
        apiKey: 'wrong',
        clinicId: '11111111-1111-4111-8111-111111111111',
        configVersionId: '22222222-2222-4222-8222-222222222222',
        provider: 'infinitepay',
      }),
    ).toThrow(/inchk_/);
  });
});
