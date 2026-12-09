import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DadosDps20261124 } from './buildDps20261124.js';
import type { ContratoSimInterceptor } from './nfseAdapter.js';
import {
  cancelarNfse,
  criarSessaoNfseSimHomologacao,
  recuperarEventoNfse,
  transmitirDpsAssinada,
} from './transmissao.js';

const CNPJ = '11222333000181';

function dps(nDPS: string, extra: Partial<DadosDps20261124> = {}): DadosDps20261124 {
  return {
    serie: '1',
    nDPS,
    cLocEmi: '3550308',
    finNFSe: '0',
    indDest: '0',
    prestador: { CNPJ, IM: '12345678', regTrib: { opSimpNac: '3', regApTribSN: '1', regEspTrib: '0' } },
    tomador: { CPF: '11144477735', xNome: 'Tomador Teste Homologacao' },
    servico: { local: { cLocPrestacao: '3550308' }, cTribNac: '050801', xDescServ: 'Banho e tosa' },
    valores: { vServ: '120.00' },
    tributacao: { issqn: { tribISSQN: '1', tpRetISSQN: '1' }, totTrib: { pTotTribSN: '4.50' } },
    ...extra,
  };
}

function sessao(interceptor?: ContratoSimInterceptor) {
  return criarSessaoNfseSimHomologacao({
    cnpj: CNPJ,
    prestadorNome: 'PETMI CLINICA LTDA',
    municipio: { cMun: '3550308', nome: 'Sao Paulo' },
    endereco: { xLgr: 'Rua Teste', nro: '10', xBairro: 'Centro', UF: 'SP', CEP: '01310100' },
    servicos: [{ codigo: '050801', descricao: 'Banho e tosa', aliquota: '2.00' }],
    clockIso: '2026-12-01T14:10:00-03:00',
    ...(interceptor ? { interceptor } : {}),
  });
}

/** Processa o POST no simulador e "perde" a resposta (timeout depois do registro). */
function perderPrimeiraRespostaDeEnvio(contador: { envios: number }): ContratoSimInterceptor {
  return async (ctx, next) => {
    const isEnvio = ctx.metodo === 'POST' && /\/nfse$/.test(ctx.path);
    if (isEnvio) contador.envios += 1;
    const resp = await next(ctx.request);
    if (isEnvio && contador.envios === 1) {
      throw Object.assign(new Error('tempo esgotado aguardando a SEFIN'), { code: 'tempo_esgotado' });
    }
    return resp;
  };
}

describe('transmitirDpsAssinada', () => {
  it('autoriza no primeiro envio', async () => {
    const s = await sessao();
    const assinada = await s.montarEAssinar(dps('101'));
    const r = await transmitirDpsAssinada(s.cliente, assinada.xml, { tentativaAnteriorPodeTerChegado: false });
    assert.equal(r.tipo, 'autorizado');
    if (r.tipo !== 'autorizado') return;
    assert.equal(r.recuperado, false);
    assert.equal(r.chaveAcesso.length, 50);
    assert.ok(r.xml.includes(assinada.idDps45));
  });

  it('resposta perdida → desconhecido; a retomada consulta e recupera a MESMA NFS-e sem reenviar', async () => {
    const contador = { envios: 0 };
    const s = await sessao(perderPrimeiraRespostaDeEnvio(contador));
    const assinada = await s.montarEAssinar(dps('102'));

    const primeira = await transmitirDpsAssinada(s.cliente, assinada.xml, { tentativaAnteriorPodeTerChegado: false });
    assert.equal(primeira.tipo, 'desconhecido');
    assert.equal(contador.envios, 1);

    const retomada = await transmitirDpsAssinada(s.cliente, assinada.xml, { tentativaAnteriorPodeTerChegado: true });
    assert.equal(retomada.tipo, 'autorizado');
    if (retomada.tipo !== 'autorizado') return;
    assert.equal(retomada.recuperado, true);
    assert.equal(contador.envios, 1, 'a retomada não pode reenviar a DPS que já gerou NFS-e');
    assert.ok(retomada.xml.includes(assinada.idDps45));
  });

  it('retomada sem NFS-e na SEFIN reenvia os mesmos bytes (mesma identidade)', async () => {
    const s = await sessao();
    const assinada = await s.montarEAssinar(dps('103'));
    const r = await transmitirDpsAssinada(s.cliente, assinada.xml, { tentativaAnteriorPodeTerChegado: true });
    assert.equal(r.tipo, 'autorizado');
    if (r.tipo !== 'autorizado') return;
    assert.equal(r.recuperado, false);
    assert.ok(r.xml.includes(assinada.idDps45));
  });

  it('recusa real devolve cStat/xMotivo da SEFIN (não "preparado")', async () => {
    const s = await sessao();
    // Código de serviço não parametrizado no município do simulador → rejeição.
    const assinada = await s.montarEAssinar(
      dps('104', { servico: { local: { cLocPrestacao: '3550308' }, cTribNac: '010101', xDescServ: 'Servico x' } }),
    );
    const r = await transmitirDpsAssinada(s.cliente, assinada.xml, { tentativaAnteriorPodeTerChegado: false });
    assert.equal(r.tipo, 'recusado');
    if (r.tipo !== 'recusado') return;
    assert.match(r.cStat, /^E\d{4}$/);
    assert.ok(r.xMotivo.length > 0);
  });
});

describe('eventos NFS-e', () => {
  it('cancelamento devolve o XML original do evento e101101 e pode ser recuperado depois', async () => {
    const s = await sessao();
    const assinada = await s.montarEAssinar(dps('201'));
    const auth = await transmitirDpsAssinada(s.cliente, assinada.xml, { tentativaAnteriorPodeTerChegado: false });
    assert.equal(auth.tipo, 'autorizado');
    if (auth.tipo !== 'autorizado') return;

    const c = await cancelarNfse(s.cliente, {
      chave: auth.chaveAcesso,
      cMotivo: '1',
      xMotivo: 'Erro na emissao do documento de teste',
      autorCnpj: CNPJ,
    });
    assert.equal(c.tipo, 'registrado');
    if (c.tipo !== 'registrado') return;
    assert.equal(c.evento.tpEvento, '101101');
    assert.match(c.evento.xml, /101101/);

    const rec = await recuperarEventoNfse(s.cliente, auth.chaveAcesso, '101101', 1);
    assert.ok(rec);
    assert.equal(rec?.tpEvento, '101101');
  });

  it('substituição: nova NFS-e autorizada e evento e105102 recuperável na original', async () => {
    const s = await sessao();
    const original = await s.montarEAssinar(dps('301'));
    const auth = await transmitirDpsAssinada(s.cliente, original.xml, { tentativaAnteriorPodeTerChegado: false });
    assert.equal(auth.tipo, 'autorizado');
    if (auth.tipo !== 'autorizado') return;

    const substituta = await s.montarEAssinar(
      dps('302', {
        substituicao: { chSubstda: auth.chaveAcesso, cMotivo: '99', xMotivo: 'Correcao de descricao do servico' },
      }),
    );
    const r = await transmitirDpsAssinada(s.cliente, substituta.xml, { tentativaAnteriorPodeTerChegado: false });
    assert.equal(r.tipo, 'autorizado');

    const ev = await recuperarEventoNfse(s.cliente, auth.chaveAcesso, '105102', 1);
    assert.ok(ev, 'a SEFIN deve registrar o evento de cancelamento por substituição');
    assert.equal(ev?.tpEvento, '105102');
  });
});
