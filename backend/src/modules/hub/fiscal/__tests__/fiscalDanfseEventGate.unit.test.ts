import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { findEventXmlForStatus } from '../fiscalHomologationLive';

const inline = (xml: string) => `ephemeral:inline-b64:${Buffer.from(xml, 'utf8').toString('base64')}`;

const AUTH = { artifact_kind: 'authorized_xml', storage_path: inline('<NFSe/>'), event_type: null };
const CANCEL = { artifact_kind: 'event_xml', storage_path: inline('<evento><e101101/></evento>'), event_type: 'e101101' };
const SUBST = { artifact_kind: 'event_xml', storage_path: inline('<evento><e105102/></evento>'), event_type: 'e105102' };

describe('DANFSe: evento exigido para cancelado/substituído', () => {
  it('cancelado sem XML do evento → sem evidência (rota responde 409)', () => {
    assert.equal(findEventXmlForStatus([AUTH], 'cancelled'), null);
  });

  it('não usa evento de outro tipo: substituído com só o cancelamento não tem evidência', () => {
    assert.equal(findEventXmlForStatus([AUTH, CANCEL], 'superseded'), null);
    assert.match(String(findEventXmlForStatus([AUTH, CANCEL], 'cancelled')), /e101101/);
    assert.match(String(findEventXmlForStatus([AUTH, SUBST], 'superseded')), /e105102/);
  });

  it('evento legado sem event_type só vale se o XML for do tipo esperado', () => {
    const legacy = { ...CANCEL, event_type: null };
    assert.ok(findEventXmlForStatus([legacy], 'cancelled'));
    assert.equal(findEventXmlForStatus([legacy], 'superseded'), null);
  });

  it('autorizado não exige evento', () => {
    assert.equal(findEventXmlForStatus([AUTH, CANCEL], 'authorized'), null);
  });
});
