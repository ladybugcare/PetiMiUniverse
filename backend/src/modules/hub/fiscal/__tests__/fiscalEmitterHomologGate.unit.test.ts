import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assertEmitterReadyForHomologation } from '../fiscalEmitterValidation';

describe('assertEmitterReadyForHomologation', () => {
  it('aceita emitente completo para NFS-e', () => {
    assert.doesNotThrow(() =>
      assertEmitterReadyForHomologation({
        cnpj: '62.312.291/0001-00',
        legal_name: 'Ladybug Care LTDA',
        im: '123456',
        address_cmun: '3513009',
      }),
    );
  });

  it('exige IM e cMun', () => {
    assert.throws(
      () =>
        assertEmitterReadyForHomologation({
          cnpj: '62312291000100',
          legal_name: 'Ladybug Care LTDA',
          im: null,
          address_cmun: '3513009',
        }),
      /inscrição municipal/i,
    );
    assert.throws(
      () =>
        assertEmitterReadyForHomologation({
          cnpj: '62312291000100',
          legal_name: 'Ladybug Care LTDA',
          im: '123',
          address_cmun: null,
        }),
      /código IBGE/i,
    );
  });
});
