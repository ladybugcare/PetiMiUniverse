import {
  buildSessionFiscalFeaturePayload,
  evaluateFiscalFeatureAccess,
} from '../fiscalFeatureFlag';
import {
  FISCAL_HOMOLOGATION_HOSTS_ALLOWLIST,
  FISCAL_PRODUCTION_HOSTS_DENYLIST,
  buildCertificateEnvelopeAad,
  canTransitionCertificateStatus,
  checkCertificatePurposeIsolation,
  checkNonProductionFiscalTarget,
} from '../contracts/security';

const CLINIC_A = '11111111-1111-4111-8111-111111111111';
const CLINIC_B = '22222222-2222-4222-8222-222222222222';

function validStagingEnv(overrides: Record<string, string | undefined> = {}) {
  return {
    NODE_ENV: 'staging',
    RAILWAY_ENVIRONMENT_NAME: 'staging',
    HUB_FISCAL_DEPLOYMENT_ENV: 'staging',
    HUB_FISCAL_ENABLED: 'true',
    HUB_FISCAL_ALLOWED_CLINIC_IDS: CLINIC_A,
    ...overrides,
  };
}

describe('fiscalFeatureFlag — proteções fail-closed', () => {
  it('falha fechada quando configuração está ausente (default off)', () => {
    const res = evaluateFiscalFeatureAccess(CLINIC_A, {});
    expect(res.enabled).toBe(false);
    expect(res.denyReason).toBe('DEPLOYMENT_ENV_INVALID');
    expect(res.productionEmissionBlocked).toBe(true);
    expect(res.transmissionEnabled).toBe(false);
    expect(res.nfe55CommercialEnabled).toBe(false);
  });

  it('falha fechada quando flag não está explicitamente definida como "true"', () => {
    expect(evaluateFiscalFeatureAccess(CLINIC_A, validStagingEnv({ HUB_FISCAL_ENABLED: undefined })).denyReason).toBe('FLAG_DISABLED');
    expect(evaluateFiscalFeatureAccess(CLINIC_A, validStagingEnv({ HUB_FISCAL_ENABLED: 'false' })).denyReason).toBe('FLAG_DISABLED');
    expect(evaluateFiscalFeatureAccess(CLINIC_A, validStagingEnv({ HUB_FISCAL_ENABLED: '1' })).denyReason).toBe('FLAG_INVALID');
    expect(evaluateFiscalFeatureAccess(CLINIC_A, validStagingEnv({ HUB_FISCAL_ENABLED: 'TRUE' })).denyReason).toBe('FLAG_INVALID');
    expect(evaluateFiscalFeatureAccess(CLINIC_A, validStagingEnv({ HUB_FISCAL_ENABLED: 'yes' })).denyReason).toBe('FLAG_INVALID');
  });

  it('falha fechada em ambientes de produção ou contraditórios', () => {
    const prodOnly = evaluateFiscalFeatureAccess(
      CLINIC_A,
      validStagingEnv({
        NODE_ENV: 'production',
        RAILWAY_ENVIRONMENT_NAME: 'production',
        HUB_FISCAL_DEPLOYMENT_ENV: 'production',
      }),
    );
    expect(prodOnly.enabled).toBe(false);
    expect(prodOnly.denyReason).toBe('DEPLOYMENT_ENV_BLOCKED');

    const prodContradiction = evaluateFiscalFeatureAccess(
      CLINIC_A,
      validStagingEnv({
        NODE_ENV: 'production',
        RAILWAY_ENVIRONMENT_NAME: 'staging',
        HUB_FISCAL_DEPLOYMENT_ENV: 'staging',
      }),
    );
    expect(prodContradiction.enabled).toBe(false);
    expect(prodContradiction.denyReason).toBe('CONFIG_CONTRADICTION');

    const stagingDevContradiction = evaluateFiscalFeatureAccess(
      CLINIC_A,
      validStagingEnv({
        RAILWAY_ENVIRONMENT_NAME: 'staging',
        HUB_FISCAL_DEPLOYMENT_ENV: 'development',
      }),
    );
    expect(stagingDevContradiction.enabled).toBe(false);
    expect(stagingDevContradiction.denyReason).toBe('CONFIG_CONTRADICTION');

    const unknownEnv = evaluateFiscalFeatureAccess(
      CLINIC_A,
      validStagingEnv({
        NODE_ENV: 'preview',
        RAILWAY_ENVIRONMENT_NAME: undefined,
        HUB_FISCAL_DEPLOYMENT_ENV: 'preview',
      }),
    );
    expect(unknownEnv.enabled).toBe(false);
    expect(unknownEnv.denyReason).toBe('DEPLOYMENT_ENV_INVALID');
  });

  it('rejeita allowlist vazia, inválida ou com wildcard', () => {
    expect(evaluateFiscalFeatureAccess(CLINIC_A, validStagingEnv({ HUB_FISCAL_ALLOWED_CLINIC_IDS: '' })).denyReason).toBe('ALLOWLIST_EMPTY');
    expect(evaluateFiscalFeatureAccess(CLINIC_A, validStagingEnv({ HUB_FISCAL_ALLOWED_CLINIC_IDS: '*' })).denyReason).toBe('ALLOWLIST_WILDCARD_FORBIDDEN');
    expect(evaluateFiscalFeatureAccess(CLINIC_A, validStagingEnv({ HUB_FISCAL_ALLOWED_CLINIC_IDS: 'all' })).denyReason).toBe('ALLOWLIST_WILDCARD_FORBIDDEN');
    expect(evaluateFiscalFeatureAccess(CLINIC_A, validStagingEnv({ HUB_FISCAL_ALLOWED_CLINIC_IDS: `${CLINIC_A}, *` })).denyReason).toBe('ALLOWLIST_WILDCARD_FORBIDDEN');
    expect(evaluateFiscalFeatureAccess(CLINIC_A, validStagingEnv({ HUB_FISCAL_ALLOWED_CLINIC_IDS: 'not-a-uuid' })).denyReason).toBe('ALLOWLIST_INVALID');
    expect(evaluateFiscalFeatureAccess(CLINIC_A, validStagingEnv({ HUB_FISCAL_ALLOWED_CLINIC_IDS: `${CLINIC_A},` })).denyReason).toBe('ALLOWLIST_INVALID');
  });

  it('bloqueia clínica fora da allowlist e clinic_id inválido', () => {
    expect(evaluateFiscalFeatureAccess(CLINIC_B, validStagingEnv()).denyReason).toBe('CLINIC_NOT_ALLOWLISTED');
    expect(evaluateFiscalFeatureAccess('invalid', validStagingEnv()).denyReason).toBe('CLINIC_ID_INVALID');
    expect(evaluateFiscalFeatureAccess(null, validStagingEnv()).denyReason).toBe('CLINIC_ID_INVALID');
  });

  it('bloqueia incondicionalmente qualquer tentativa de habilitar tpAmb=1, produção ou NF-e 55 comercial via env vars', () => {
    const prodAttempts = [
      { HUB_FISCAL_ALLOW_PRODUCTION: 'true' },
      { HUB_FISCAL_PROD_ENABLED: '1' },
      { HUB_FISCAL_PRODUCTION_EMISSION_ENABLED: 'yes' },
      { HUB_FISCAL_TP_AMB: '1' },
      { HUB_FISCAL_ENVIRONMENT: 'production' },
      { HUB_FISCAL_ENVIRONMENT: 'prod' },
    ];
    for (const override of prodAttempts) {
      const res = evaluateFiscalFeatureAccess(CLINIC_A, validStagingEnv(override));
      expect(res.enabled).toBe(false);
      expect(res.denyReason).toBe('PRODUCTION_EMISSION_COMPILED_LOCK');
    }

    const nfe55Attempt = evaluateFiscalFeatureAccess(
      CLINIC_A,
      validStagingEnv({ HUB_FISCAL_NFE55_COMMERCIAL_ENABLED: 'true' }),
    );
    expect(nfe55Attempt.enabled).toBe(false);
    expect(nfe55Attempt.denyReason).toBe('NFE55_COMMERCIAL_COMPILED_LOCK');
  });

  it('habilita apenas fundação em homologação (tpAmb=2, sem transmissão) para clínica na allowlist', () => {
    const res = evaluateFiscalFeatureAccess(CLINIC_A, validStagingEnv());
    expect(res).toEqual({
      enabled: true,
      denyReason: null,
      deploymentEnv: 'staging',
      fiscalEnvironment: 'homologation',
      tpAmb: 2,
      gate0Status: 'closed',
      productionEmissionBlocked: true,
      transmissionEnabled: false,
      nfe55CommercialEnabled: false,
    });

    const sessionPayload = buildSessionFiscalFeaturePayload(CLINIC_A, validStagingEnv());
    expect(sessionPayload).toEqual({
      enabled: true,
      environment: 'homologation',
      gate0_status: 'closed',
      production_emission_blocked: true,
      transmission_enabled: false,
      nfe55_commercial_enabled: false,
    });
  });
});

describe('contracts/security — bloqueios de endpoints governamentais e cofre de certificados', () => {
  it('bloqueia tpAmb=1, ambiente production, hosts de produção e NF-e 55 comercial', () => {
    expect(
      checkNonProductionFiscalTarget({ tpAmb: 1, environment: 'homologation', model: 'nfse' }),
    ).toMatchObject({ allowed: false, code: 'PRODUCTION_TP_AMB_BLOCKED' });

    expect(
      checkNonProductionFiscalTarget({ tpAmb: 2, environment: 'production', model: 'nfce' }),
    ).toMatchObject({ allowed: false, code: 'PRODUCTION_ENVIRONMENT_BLOCKED' });

    expect(
      checkNonProductionFiscalTarget({ tpAmb: 2, environment: 'homologation', model: 'nfe' }),
    ).toMatchObject({ allowed: false, code: 'NFE55_COMMERCIAL_BLOCKED' });

    for (const host of FISCAL_PRODUCTION_HOSTS_DENYLIST) {
      expect(
        checkNonProductionFiscalTarget({
          tpAmb: 2,
          environment: 'homologation',
          model: 'nfse',
          endpointHost: host,
        }),
      ).toMatchObject({ allowed: false, code: 'PRODUCTION_HOST_BLOCKED' });
    }

    expect(
      checkNonProductionFiscalTarget({
        tpAmb: 2,
        environment: 'homologation',
        model: 'nfce',
        endpointHost: 'evil.example.com',
      }),
    ).toMatchObject({ allowed: false, code: 'HOST_NOT_IN_HOMOLOGATION_ALLOWLIST' });

    for (const host of FISCAL_HOMOLOGATION_HOSTS_ALLOWLIST) {
      expect(
        checkNonProductionFiscalTarget({
          tpAmb: 2,
          environment: 'homologation',
          model: 'nfce',
          endpointHost: host,
        }),
      ).toEqual({ allowed: true });
    }
  });

  it('valida AAD, estado superseded e isolamento estrito entre certificado fiscal e assinatura veterinária', () => {
    const aad = buildCertificateEnvelopeAad({
      tenantId: CLINIC_A,
      ownerKind: 'fiscal_emitter',
      ownerId: CLINIC_B,
      purpose: 'fiscal_emission_homolog',
      environment: 'homologation',
      secretType: 'pfx',
      cryptoVersion: 'v1',
    });
    expect(aad).toBe(`v1|${CLINIC_A}|fiscal_emitter|${CLINIC_B}|fiscal_emission_homolog|homologation|pfx`);

    expect(canTransitionCertificateStatus('active', 'superseded')).toBe(true);
    expect(canTransitionCertificateStatus('expiring', 'superseded')).toBe(true);
    expect(canTransitionCertificateStatus('logically_deleted', 'active')).toBe(false);

    // Certificado veterinário NÃO pode ser usado em emissão fiscal
    expect(
      checkCertificatePurposeIsolation({
        storedOwnerKind: 'veterinary_professional',
        storedPurpose: 'vet_document_signature',
        storedEnvironment: 'clinical',
        requestedOwnerKind: 'fiscal_emitter',
        requestedPurpose: 'fiscal_emission_homolog',
        requestedEnvironment: 'homologation',
      }).allowed,
    ).toBe(false);

    // Certificado fiscal de homologação NÃO pode ser usado em produção
    expect(
      checkCertificatePurposeIsolation({
        storedOwnerKind: 'fiscal_emitter',
        storedPurpose: 'fiscal_emission_homolog',
        storedEnvironment: 'homologation',
        requestedOwnerKind: 'fiscal_emitter',
        requestedPurpose: 'fiscal_emission_prod',
        requestedEnvironment: 'production',
      }).allowed,
    ).toBe(false);

    // Mesmo titular, finalidade e ambiente de homologação → permitido no contrato
    expect(
      checkCertificatePurposeIsolation({
        storedOwnerKind: 'fiscal_emitter',
        storedPurpose: 'fiscal_emission_homolog',
        storedEnvironment: 'homologation',
        requestedOwnerKind: 'fiscal_emitter',
        requestedPurpose: 'fiscal_emission_homolog',
        requestedEnvironment: 'homologation',
      }),
    ).toEqual({ allowed: true });
  });
});
