import { decryptApiKey, decryptRecebeSecret, encryptApiKey, encryptRecebeSecret } from '../recebeSecrets.js';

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

  it('cifra token OAuth sem prefixo inchk_', () => {
    const blob = encryptRecebeSecret({
      plaintext: 'oauth-access-token-without-inchk-prefix',
      clinicId: '11111111-1111-4111-8111-111111111111',
      configVersionId: '22222222-2222-4222-8222-222222222222',
      provider: 'mercadopago',
      purpose: 'oauth_access_token',
    });
    expect(decryptRecebeSecret(blob)).toBe('oauth-access-token-without-inchk-prefix');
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
