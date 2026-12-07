import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizarDecimalXsd, assertXsdDecimal } from './decimal.js';
import { normalizarIdDpsConsulta } from './nfse/nfseAdapter.js';
import { buildNfceHomologationDraft } from './nfce/builder.js';
import { assertNfe55CommercialBlocked, validateExternalNfeDocument } from './nfe/externalValidation.js';
import {
  assertHomologationOnlyTransport,
  ErroBloqueioProducaoEngine,
} from './security/transportGuards.js';
import {
  assertFencingToken,
  buildOutboxIdempotencyKey,
  nextFencingToken,
} from './outbox/types.js';
import {
  createSyntheticVaultRecord,
  generateSyntheticCertificate,
  logicallyDeleteVaultRecord,
  openSecretEnvelope,
  sealSecretWithEnvelope,
  transitionVaultStatus,
  CRYPTO_VERSION_V1,
} from './vault/syntheticVault.js';
import { createInMemoryKekProvider } from './vault/kekProvider.js';
import { randomBytes } from 'node:crypto';
import { buildCertificateEnvelopeAad } from '@petimi/fiscal-contracts';

describe('decimal XSD lexical', () => {
  it('normaliza TSDec2V2 com casas variáveis sem float', () => {
    assert.equal(normalizarDecimalXsd('6', 'TSDec2V2'), '6.00');
    assert.equal(normalizarDecimalXsd('6.0', 'TSDec2V2'), '6.00');
    assert.equal(normalizarDecimalXsd('6,5', 'TSDec2V2'), '6.50');
    assertXsdDecimal('6.00', 'TSDec2V2');
  });
});

describe('NFS-e id DPS 45↔42', () => {
  it('normaliza id 45 e 42 para os mesmos canônicos', () => {
    // cLocEmi(7) + tpInsc(1) + inscricao(14) + serie(5) + nDPS(15) = 42
    const valid42 = '3550308' + '2' + '12345678000199' + '00001' + '000000000000001';
    assert.equal(valid42.length, 42);
    const from42 = normalizarIdDpsConsulta(valid42);
    const from45 = normalizarIdDpsConsulta(`DPS${valid42}`);
    assert.equal(from42.idConsulta42, valid42);
    assert.equal(from42.idDps45, `DPS${valid42}`);
    assert.equal(from45.idConsulta42, from42.idConsulta42);
    assert.equal(from45.nDps15, '000000000000001');
  });

  it('rejeita nDPS zerado', () => {
    const bad = '35503082' + '12345678000199' + '00001' + '000000000000000';
    assert.throws(() => normalizarIdDpsConsulta(bad));
  });
});

describe('guards de transporte', () => {
  it('bloqueia host de produção e tpAmb=1', () => {
    assert.throws(
      () =>
        assertHomologationOnlyTransport(
          'https://sefin.nfse.gov.br/nfse',
          undefined,
          'homologation_live',
        ),
      ErroBloqueioProducaoEngine,
    );
    assert.throws(
      () =>
        assertHomologationOnlyTransport(
          'https://sefin.producaorestrita.nfse.gov.br/nfse',
          '<DPS><infDPS><tpAmb>1</tpAmb></infDPS></DPS>',
          'homologation_live',
        ),
      ErroBloqueioProducaoEngine,
    );
  });

  it('aceita host de produção restrita em modo homologation_live', () => {
    assert.doesNotThrow(() =>
      assertHomologationOnlyTransport(
        'https://sefin.producaorestrita.nfse.gov.br/nfse',
        '<DPS><infDPS><tpAmb>2</tpAmb></infDPS></DPS>',
        'homologation_live',
      ),
    );
  });
});

describe('NFC-e draft homologação', () => {
  it('monta rascunho tpAmb=2 e marca placeholders contábeis', () => {
    const draft = buildNfceHomologationDraft({
      serie: 1,
      nNF: 10,
      emitCnpj: '12.345.678/0001-99',
      emitIe: '123456789',
      cMun: '3550308',
      items: [
        {
          cProd: 'RACAO-001',
          xProd: 'Ração teste',
          ncm: '23091000',
          cfop: '5102',
          csosn: '102',
          uCom: 'UN',
          qCom: '1',
          vUnCom: '89.9',
          taxPlaceholderStatus: 'pending_accountant_approval',
        },
      ],
      payments: [{ tPag: '17', vPagCents: 8990 }],
    });
    assert.equal(draft.tpAmb, 2);
    assert.equal(draft.modelo, '65');
    assert.equal(draft.items[0]!.vUnCom, '89.90');
    assert.ok(draft.warnings.some((w) => w.includes('parecer contábil')));
  });
});

describe('NF-e 55 comercial bloqueada + validação externa', () => {
  it('mantém lock comercial e valida chave estrutural', () => {
    assert.doesNotThrow(() => assertNfe55CommercialBlocked());
    const bad = validateExternalNfeDocument({
      accessKey: '123',
      level: 'structural',
    });
    assert.equal(bad.ok, false);
    const key = '35260112345678000199550010000000011123456789';
    assert.equal(key.length, 44);
    const ok = validateExternalNfeDocument({ accessKey: key, level: 'structural' });
    assert.equal(ok.ok, true);
  });
});

describe('outbox fencing', () => {
  it('incrementa fencing e rejeita token stale/expirado', () => {
    assert.equal(nextFencingToken(0), 1);
    assert.deepEqual(
      assertFencingToken({
        expected: 3,
        observed: 2,
        leaseExpiresAtIso: '2099-01-01T00:00:00.000Z',
        nowIso: '2026-12-05T00:00:00.000Z',
      }),
      { valid: false, reason: 'stale_fencing_token' },
    );
    const key = buildOutboxIdempotencyKey({
      clinicId: '11111111-1111-4111-8111-111111111111',
      kind: 'transmit_document',
      documentId: 'doc-1',
      operationFingerprint: 'nfse:homolog:1',
    });
    assert.ok(key.includes('transmit_document'));
  });
});

describe('cofre sintético AES-GCM + AAD', () => {
  it('sela/abre material sintético e aplica wipe em exclusão lógica', () => {
    const kek = randomBytes(32);
    const material = generateSyntheticCertificate({
      subjectCn: 'EMITENTE TESTE LTDA',
      subjectDocument: '12345678000199',
    });
    const record = createSyntheticVaultRecord({
      vaultId: 'vault-1',
      tenantId: '11111111-1111-4111-8111-111111111111',
      ownerKind: 'fiscal_emitter',
      ownerId: '33333333-3333-4333-8333-333333333333',
      purpose: 'fiscal_emission_homolog',
      environment: 'homologation',
      secretType: 'pfx',
      material,
      kek,
      kekKeyId: 'dev-kek-1',
    });
    assert.equal(record.status, 'pending_validation');
    assert.ok(record.envelope);
    assert.equal(record.envelope!.cryptoVersion, CRYPTO_VERSION_V1);
    assert.ok(!record.maskedDocument.includes('12345678000199'));

    const expectedAad = buildCertificateEnvelopeAad({
      tenantId: record.tenantId,
      ownerKind: record.ownerKind,
      ownerId: record.ownerId,
      purpose: record.purpose,
      environment: record.environment,
      secretType: record.secretType,
      cryptoVersion: CRYPTO_VERSION_V1,
    });
    const opened = openSecretEnvelope({
      envelope: record.envelope!,
      kek,
      expectedAad,
    });
    assert.equal(opened.toString('utf8'), material.privateKeyPem);

    // AAD divergente deve falhar
    assert.throws(() =>
      openSecretEnvelope({
        envelope: record.envelope!,
        kek,
        expectedAad: expectedAad + '|tamper',
      }),
    );

    const active = { ...record, status: transitionVaultStatus(record.status, 'active') };
    const deleted = logicallyDeleteVaultRecord(active);
    assert.equal(deleted.status, 'logically_deleted');
    assert.equal(deleted.envelope, null);

    // Produção bloqueada
    assert.throws(() =>
      createSyntheticVaultRecord({
        ...{
          vaultId: 'vault-2',
          tenantId: record.tenantId,
          ownerKind: 'fiscal_emitter' as const,
          ownerId: record.ownerId,
          purpose: 'fiscal_emission_prod' as const,
          environment: 'homologation' as const,
          secretType: 'pfx' as const,
          material,
          kek,
          kekKeyId: 'dev-kek-1',
        },
      }),
    );
  });

  it('usa nonce exclusivo por operação de selagem', () => {
    const kek = randomBytes(32);
    const aadInput = {
      tenantId: '11111111-1111-4111-8111-111111111111',
      ownerKind: 'fiscal_emitter' as const,
      ownerId: '33333333-3333-4333-8333-333333333333',
      purpose: 'fiscal_emission_homolog' as const,
      environment: 'homologation' as const,
      secretType: 'pfx' as const,
      cryptoVersion: CRYPTO_VERSION_V1,
    };
    const a = sealSecretWithEnvelope({
      plaintext: Buffer.from('secret-a'),
      kek,
      kekKeyId: 'k1',
      aadInput,
    });
    const b = sealSecretWithEnvelope({
      plaintext: Buffer.from('secret-a'),
      kek,
      kekKeyId: 'k1',
      aadInput,
    });
    assert.notEqual(a.nonceB64, b.nonceB64);
  });

  it('KekProvider in-memory wrap/unwrap/rotate (somente sintético)', async () => {
    const k1 = randomBytes(32);
    const k2 = randomBytes(32);
    const provider = createInMemoryKekProvider({
      keys: { 'kek-v1': k1, 'kek-v2': k2 },
      defaultKeyId: 'kek-v1',
    });
    const dek = randomBytes(32);
    const wrapped = await provider.wrapDek(dek);
    assert.equal(wrapped.kekKeyId, 'kek-v1');
    const opened = await provider.unwrapDek(wrapped);
    assert.deepEqual(opened, dek);
    const rotated = await provider.rotate(wrapped, 'kek-v2');
    assert.equal(rotated.kekKeyId, 'kek-v2');
    assert.deepEqual(await provider.unwrapDek(rotated), dek);
  });
});
