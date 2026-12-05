import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ErroDeConfiguracao, ErroDeTempoEsgotado, ErroRespostaInvalida } from 'sinete/core';
import type {
  FiltroPendentes,
  GravacaoTransmissao,
  Recusa,
  RecusaRegistrada,
  RegistroTransmissao,
  TipoDocumento,
  TransmissaoStore,
  Trava,
} from 'sinete/emissor';
import {
  abrirCertificado,
  ErroTransmissaoEmAndamento,
  ErroTravaPerdida,
  retomarPendentes,
} from 'sinete/emissor';
import { criarNfseSim, pfxSintetico } from '@sinete/sefaz-sim';
import {
  criarIdentidadeSim,
  criarRelogioFixo,
  DEFAULT_SIM_NFSE_CONFIG,
} from '../env.js';
import type { DadosDps20261124 } from './build-dps-20261124.js';
import {
  criarEmissorNfseAdaptado,
  criarSimTransporteContratoReal,
  normalizarIdDpsConsulta,
  type ContratoSimInterceptor,
} from './nfse-adapter.js';

// ============================================================================
// Store persistente em arquivo JSON temporário (simula reinício real de processo)
// ============================================================================

interface PersistedRow {
  tipo: TipoDocumento;
  ref: string;
  token?: string;
  travaAte: number;
  atividadeEm: number;
  gravado?: {
    xml: string;
    id: string;
    meta: Readonly<Record<string, unknown>>;
    gravacao: string;
    assinadoEm: number;
    tentativas: number;
    ultimaTentativaEm?: number;
    alertadoEm?: number;
  };
}

interface PersistedDb {
  sequencia: number;
  rows: Record<string, PersistedRow>;
  recusas: Record<
    string,
    { digest: string; cStat: string; xMotivo: string; em: number; primeira: number; vezes: number }
  >;
}

/**
 * Implementação persistente em arquivo JSON (exclusiva para esta suíte de testes) para comprovar
 * recuperação após encerramento completo de processo e criação de nova instância sem memória compartilhada.
 */
function criarFileTransmissaoStore(
  filePath: string,
  relogio: { agora(): Date },
): TransmissaoStore {
  const agora = () => relogio.agora().getTime();
  const instante = (ms: number) => {
    const d = relogio.agora();
    d.setTime(ms);
    return d;
  };
  const key = (tipo: TipoDocumento, ref: string) => `${tipo}::${ref}`;

  const load = (): PersistedDb => {
    if (!fs.existsSync(filePath)) return { sequencia: 0, rows: {}, recusas: {} };
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as PersistedDb;
  };

  const save = (db: PersistedDb) => {
    fs.writeFileSync(filePath, JSON.stringify(db, null, 2), 'utf8');
  };

  const emVigor = (row: PersistedRow | undefined, t: Trava) =>
    row !== undefined && row.token === t.token && row.travaAte > agora();

  const toRegistro = (row: PersistedRow): RegistroTransmissao => {
    const g = row.gravado!;
    return {
      tipo: row.tipo,
      ref: row.ref,
      xml: g.xml,
      id: g.id,
      gravacao: g.gravacao,
      assinadoEm: instante(g.assinadoEm),
      meta: g.meta,
      tentativas: g.tentativas,
      ...(g.ultimaTentativaEm === undefined ? {} : { ultimaTentativaEm: instante(g.ultimaTentativaEm) }),
      ...(g.alertadoEm === undefined ? {} : { alertadoEm: instante(g.alertadoEm) }),
    };
  };

  return {
    async travar(tipo, ref, prazoMs) {
      const db = load();
      const k = key(tipo, ref);
      const t = agora();
      const existente = db.rows[k];
      if (existente?.token !== undefined && existente.travaAte > t) {
        return undefined;
      }
      const token = `tok-${++db.sequencia}`;
      db.rows[k] = {
        tipo,
        ref,
        token,
        travaAte: t + prazoMs,
        atividadeEm: t,
        ...(existente?.gravado ? { gravado: existente.gravado } : {}),
      };
      save(db);
      return { tipo, ref, token };
    },

    async renovar(trava, prazoMs) {
      const db = load();
      const row = db.rows[key(trava.tipo, trava.ref)];
      if (!emVigor(row, trava)) return false;
      row!.travaAte = agora() + prazoMs;
      save(db);
      return true;
    },

    async soltar(trava) {
      const db = load();
      const k = key(trava.tipo, trava.ref);
      const row = db.rows[k];
      if (row === undefined || row.token !== trava.token) return;
      if (row.gravado === undefined) {
        delete db.rows[k];
      } else {
        delete row.token;
        row.travaAte = 0;
        row.atividadeEm = agora();
      }
      save(db);
    },

    async ler(tipo, ref) {
      const db = load();
      const row = db.rows[key(tipo, ref)];
      return row?.gravado ? toRegistro(row) : undefined;
    },

    async gravar(trava, gravacao: GravacaoTransmissao) {
      const db = load();
      const k = key(trava.tipo, trava.ref);
      const row = db.rows[k];
      if (!emVigor(row, trava)) throw new ErroTravaPerdida('trava expirada ou de outro processo ao gravar');
      if (row!.gravado !== undefined) throw new Error('bytes já gravados para este ref');
      const t = agora();
      row!.gravado = {
        xml: gravacao.xml,
        id: gravacao.id,
        meta: gravacao.meta,
        gravacao: `grav-${++db.sequencia}`,
        assinadoEm: t,
        tentativas: 0,
      };
      row!.atividadeEm = t;
      save(db);
      return toRegistro(row!);
    },

    async descartar(trava) {
      const db = load();
      const k = key(trava.tipo, trava.ref);
      const row = db.rows[k];
      if (!emVigor(row, trava)) throw new ErroTravaPerdida('trava expirada ou de outro processo ao descartar');
      delete row!.gravado;
      row!.atividadeEm = agora();
      save(db);
    },

    async concluir(trava) {
      const db = load();
      const k = key(trava.tipo, trava.ref);
      const row = db.rows[k];
      if (row === undefined || row.token !== trava.token) return;
      delete db.rows[k];
      save(db);
    },

    async listarPendentes(filtro: FiltroPendentes) {
      const db = load();
      const t = agora();
      const out: RegistroTransmissao[] = [];
      for (const row of Object.values(db.rows)) {
        if (!row.gravado) continue;
        if (row.token !== undefined && row.travaAte > t) continue;
        if (t - row.gravado.assinadoEm > filtro.idadeMaximaMs) continue;
        if (t - row.atividadeEm < filtro.paradaHaMs) continue;
        if (
          row.gravado.alertadoEm !== undefined &&
          row.gravado.ultimaTentativaEm !== undefined &&
          t - row.gravado.ultimaTentativaEm < filtro.intervaloDepoisDoAlertaMs
        ) {
          continue;
        }
        out.push(toRegistro(row));
      }
      return out.slice(0, filtro.limite);
    },

    async registrarTentativa(registro, opcoes) {
      const db = load();
      const row = db.rows[key(registro.tipo, registro.ref)];
      if (!row?.gravado || row.gravado.gravacao !== registro.gravacao) {
        return { registrada: false, alertou: false };
      }
      const t = agora();
      row.gravado.tentativas += 1;
      row.gravado.ultimaTentativaEm = t;
      row.atividadeEm = t;
      let alertou = false;
      if (opcoes.alertar && row.gravado.alertadoEm === undefined) {
        row.gravado.alertadoEm = t;
        alertou = true;
      }
      save(db);
      return { registrada: true, alertou };
    },

    async registrarRecusa(tipo, ref, recusa: Recusa, janelaMs: number) {
      const db = load();
      const k = key(tipo, ref);
      const t = agora();
      const prev = db.recusas[k];
      const mesma =
        prev !== undefined &&
        prev.digest === recusa.digest &&
        prev.cStat === recusa.cStat &&
        t - prev.primeira <= janelaMs;
      db.recusas[k] = {
        ...recusa,
        em: t,
        primeira: mesma ? prev.primeira : t,
        vezes: mesma ? prev.vezes + 1 : 1,
      };
      save(db);
    },

    async recusaRecente(tipo, ref, janelaMs: number): Promise<RecusaRegistrada | undefined> {
      const db = load();
      const r = db.recusas[key(tipo, ref)];
      if (!r || agora() - r.primeira > janelaMs) return undefined;
      return {
        digest: r.digest,
        cStat: r.cStat,
        xMotivo: r.xMotivo,
        recusadaEm: instante(r.em),
        primeiraEm: instante(r.primeira),
        vezes: r.vezes,
      };
    },
  };
}

// ============================================================================
// Helpers de simulação
// ============================================================================

function montarEntrada(nDPS: string, vServ = '120.00', subst?: DadosDps20261124['substituicao']): DadosDps20261124 {
  const cfg = DEFAULT_SIM_NFSE_CONFIG;
  return {
    serie: '1',
    nDPS,
    cLocEmi: cfg.cMun,
    finNFSe: '0',
    indDest: '0',
    ...(subst ? { substituicao: subst } : {}),
    prestador: {
      CNPJ: cfg.cnpj,
      IM: cfg.im,
      regTrib: { opSimpNac: '3', regApTribSN: '1', regEspTrib: '0' },
    },
    tomador: { CPF: '11144477735', xNome: 'Tomador Teste Idempotencia' },
    servico: {
      local: { cLocPrestacao: cfg.cMun },
      cTribNac: cfg.cTribNac,
      xDescServ: `Servico de teste idempotencia nDPS=${nDPS}`,
    },
    valores: { vServ },
    tributacao: {
      issqn: { tribISSQN: '1', tpRetISSQN: '1' },
      totTrib: { pTotTribSN: '6.00' },
    },
  };
}

function criarSimPadrao(relogio: ReturnType<typeof criarRelogioFixo>, servAssinador: Awaited<ReturnType<typeof criarIdentidadeSim>>['servidor']['assinador']) {
  const cfg = DEFAULT_SIM_NFSE_CONFIG;
  return criarNfseSim({
    relogio,
    assinador: servAssinador,
    ambiente: 'homologacao',
    municipios: [
      {
        cMun: cfg.cMun,
        nome: cfg.xMun,
        convenioDesde: '2023-01-01',
        prazoCancelamentoDias: 30,
        servicos: [
          {
            codigo: cfg.cTribNac,
            descricao: 'Servico teste idempotencia',
            aliquotas: [{ aliquota: '2.00', inicio: '2025-01-01' }],
          },
        ],
      },
    ],
    contribuintes: [
      {
        CNPJ: cfg.cnpj,
        xNome: cfg.xNome,
        endereco: {
          xLgr: 'Avenida Paulista',
          nro: '1000',
          xBairro: 'Bela Vista',
          cMun: cfg.cMun,
          UF: cfg.uf,
          CEP: cfg.cep,
        },
      },
    ],
  });
}

function extrairNdpsDeXml(xml: string): string | undefined {
  return /<nDPS>(\d+)<\/nDPS>/.exec(xml)?.[1];
}

async function runSuite() {
  console.log('=== Suíte de Idempotência e Recuperação de Falhas Distribuídas (NFS-e) ===\n');
  console.log(
    'Nota arquitetural:\n' +
      '  • Retomada operacional de nota JÁ AUTORIZADA (poc:1:ladybug:retomar / poc:1:cancelar-nota) consulta XML/eventos existentes sem emitir.\n' +
      '  • Esta suíte valida os 7 cenários de falhas distribuídas ANTES, DURANTE e APÓS a transmissão, sem jamais criar novo nDPS em estado UNKNOWN.\n',
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'petmi-nfse-idem-'));
  try {
    const relogio = criarRelogioFixo('2026-12-01T15:00:00-03:00');
    const idSim = await criarIdentidadeSim(relogio, DEFAULT_SIM_NFSE_CONFIG.cnpj);
    const pfxBytes = pfxSintetico(idSim.titular, 'sim-test', { cadeia: [idSim.ac] });
    const certAberto = await abrirCertificado({ pfx: pfxBytes, senha: 'sim-test' }, { relogio });

    // ------------------------------------------------------------------------
    // Cenário 1: Timeout ANTES da autorização (servidor não processou)
    // ------------------------------------------------------------------------
    {
      const sim = criarSimPadrao(relogio, idSim.servidor.assinador);
      const store = criarFileTransmissaoStore(path.join(tmpDir, 'c1.json'), relogio);
      const caminhos: string[] = [];
      const ndpsEnviados: string[] = [];
      let simularTimeoutPrimeiroPost = true;
      const interceptor: ContratoSimInterceptor = async (ctx, next) => {
        caminhos.push(`${ctx.metodo} ${ctx.path}`);
        if (ctx.metodo === 'POST' && ctx.path === '/sefin/nfse') {
          ndpsEnviados.push('POST:/nfse');
          if (simularTimeoutPrimeiroPost) {
            simularTimeoutPrimeiroPost = false;
            throw new ErroDeTempoEsgotado('timeout antes da recepção pela SEFIN', 50);
          }
        }
        return next(ctx.request);
      };
      const decididos: string[] = [];
      const emissor = await criarEmissorNfseAdaptado({
        certificado: certAberto,
        leiauteEnvio: 'sim-20260727',
        store,
        relogio,
        transporte: () =>
          criarSimTransporteContratoReal(sim, {
            certificadoDoCliente: idSim.titular.der,
            interceptor,
          }),
        aoDecidir: async (_reg, d) => {
          if (d.tipo === 'autorizado') decididos.push(d.protocolo.chaveAcesso);
        },
      });

      const d1 = await emissor.emitir('obrigacao-1', montarEntrada('3001'));
      assert.equal(d1.tipo, 'autorizado');
      assert.equal(sim.inspecao.nfses().length, 1);
      assert.equal(extrairNdpsDeXml(d1.proc), '3001');
      assert.equal(decididos.length, 1);
      // Prova: 1º POST deu timeout antes -> consultou GET /dps/{42-pos} (404) -> reenviou os MESMOS bytes -> concluiu
      const id42 = normalizarIdDpsConsulta(d1.id).idConsulta42;
      assert.deepEqual(caminhos, [
        'POST /sefin/nfse',
        `GET /sefin/dps/${id42}`,
        'POST /sefin/nfse',
      ]);
      assert.equal(await store.ler('nfse', 'obrigacao-1'), undefined);
      await emissor.fechar();
      console.log('1. Timeout ANTES da autorização (404 no /dps/{id42} -> reenvia mesmos bytes/nDPS): PASS');
    }

    // ------------------------------------------------------------------------
    // Cenário 2: Perda de resposta APÓS autorização (nota nasceu na SEFIN)
    // ------------------------------------------------------------------------
    {
      const sim = criarSimPadrao(relogio, idSim.servidor.assinador);
      const store = criarFileTransmissaoStore(path.join(tmpDir, 'c2.json'), relogio);
      const chamadas: string[] = [];
      sim.injetarFalha({ tipo: 'derrubar', fase: 'depois' }, { rota: 'emitir', vezes: 1 });
      const emissor = await criarEmissorNfseAdaptado({
        certificado: certAberto,
        leiauteEnvio: 'sim-20260727',
        store,
        relogio,
        transporte: () =>
          criarSimTransporteContratoReal(sim, {
            certificadoDoCliente: idSim.titular.der,
            interceptor: (ctx, next) => {
              chamadas.push(`${ctx.metodo} ${ctx.path}`);
              return next(ctx.request);
            },
          }),
        aoDecidir: async () => {},
      });

      const d2 = await emissor.emitir('obrigacao-2', montarEntrada('3002'));
      assert.equal(d2.tipo, 'autorizado');
      assert.equal(sim.inspecao.nfses().length, 1);
      assert.equal(chamadas.filter((c) => c === 'POST /sefin/nfse').length, 1, 'NÃO deve reenviar POST /nfse');
      assert.ok(
        chamadas.some((c) => c.startsWith('GET /sefin/dps/') && !c.includes('/dps/DPS')),
        'Deve consultar /dps com 42 posições',
      );
      await emissor.fechar();
      console.log('2. Perda de resposta APÓS autorização (recupera via /dps/{id42} + /nfse/{chave}, zero reenvio): PASS');
    }

    // ------------------------------------------------------------------------
    // Cenário 3: Recuperação após reiniciar o processo (Processo A morre, Processo B retoma do disco)
    // ------------------------------------------------------------------------
    {
      const sim = criarSimPadrao(relogio, idSim.servidor.assinador);
      const dbPath = path.join(tmpDir, 'c3-restart.json');
      const storeA = criarFileTransmissaoStore(dbPath, relogio);
      // Simula processo A: grava os bytes e sofre queda/timeout na rede + na consulta imediata -> encerra pendente
      sim.injetarFalha({ tipo: 'derrubar', fase: 'depois' }, { rota: 'emitir', vezes: 1 });
      sim.injetarFalha({ tipo: 'derrubar', fase: 'antes' }, { rota: 'consultarDps', vezes: 1 });

      const emissorA = await criarEmissorNfseAdaptado({
        certificado: certAberto,
        leiauteEnvio: 'sim-20260727',
        store: storeA,
        relogio,
        transporte: () =>
          criarSimTransporteContratoReal(sim, {
            certificadoDoCliente: idSim.titular.der,
          }),
        aoDecidir: async () => {},
      });

      const pend = await emissorA.emitir('obrigacao-3', montarEntrada('3003'));
      assert.equal(pend.tipo, 'pendente');
      assert.equal(pend.motivo, 'sem-resposta');
      const gravadoAntesCrash = await storeA.ler('nfse', 'obrigacao-3');
      assert.ok(gravadoAntesCrash !== undefined, 'Bytes assinados precisam permanecer persistidos em disco após pendente');
      await emissorA.fechar();

      // Processo B (instância totalmente nova, com relógio avançado +2 min e store lido apenas do arquivo JSON):
      // Se Processo B tentar assinar/remontar nova DPS, o assinador spy explode!
      const relogioB = criarRelogioFixo('2026-12-01T15:02:00-03:00');
      const storeB = criarFileTransmissaoStore(dbPath, relogioB);
      let assinadorChamadoNoProcessoB = false;
      const assinadorSpy = {
        assinar: async () => {
          assinadorChamadoNoProcessoB = true;
          throw new Error('BUG: Processo B não pode remontar/reassinar quando já existem bytes gravados!');
        },
      };
      const decididosB: string[] = [];
      const certB = { ...certAberto, assinador: assinadorSpy as never };
      const emissorB = await criarEmissorNfseAdaptado({
        certificado: certB,
        leiauteEnvio: 'sim-20260727',
        store: storeB,
        relogio: relogioB,
        transporte: () =>
          criarSimTransporteContratoReal(sim, {
            certificadoDoCliente: idSim.titular.der,
          }),
        aoDecidir: async (_reg, d) => {
          if (d.tipo === 'autorizado') decididosB.push(d.protocolo.chaveAcesso);
        },
      });

      // Testa também `retomarPendentes` (job de retomada após reinício)
      const resumoJob = await retomarPendentes({
        store: storeB,
        usarEmissor: (_registro, fn) => fn(emissorB),
        relogio: relogioB,
        politica: {
          idadeMaximaMs: 24 * 60 * 60 * 1000,
          paradaHaMs: 30_000,
          lote: 10,
          prazoMs: 60_000,
          alertarDepoisDe: 3,
          intervaloDepoisDoAlertaMs: 5 * 60_000,
        },
        aoAlertar: () => {
          throw new Error('Não deveria alertar na retomada bem-sucedida de processo B');
        },
      });
      assert.equal(assinadorChamadoNoProcessoB, false, 'Não pode remontar/reassinar no restart');
      assert.equal(resumoJob.desfechos.resolvida, 1);
      assert.equal(decididosB.length, 1);
      assert.equal(sim.inspecao.nfses().length, 1);
      assert.equal(extrairNdpsDeXml(sim.inspecao.nfses()[0]!.xml), '3003');
      assert.equal(await storeB.ler('nfse', 'obrigacao-3'), undefined);
      await emissorB.fechar();
      console.log('3. Recuperação após reiniciar o processo (FileTransmissaoStore + retomarPendentes, sem reemitir/remontar): PASS');
    }

    // ------------------------------------------------------------------------
    // Cenário 4: Tentativas concorrentes (lock + fencing de trava vencida)
    // ------------------------------------------------------------------------
    {
      const sim = criarSimPadrao(relogio, idSim.servidor.assinador);
      const dbPath = path.join(tmpDir, 'c4-lock.json');
      const store1 = criarFileTransmissaoStore(dbPath, relogio);
      const store2 = criarFileTransmissaoStore(dbPath, relogio);

      // Injeta atraso no sim para manter processo 1 em voo enquanto processo 2 tenta concorrer
      sim.injetarFalha({ tipo: 'atraso', ms: 120 }, { rota: 'emitir', vezes: 1 });
      const emissor1 = await criarEmissorNfseAdaptado({
        certificado: certAberto,
        leiauteEnvio: 'sim-20260727',
        store: store1,
        relogio,
        transporte: () => criarSimTransporteContratoReal(sim, { certificadoDoCliente: idSim.titular.der }),
        aoDecidir: async () => {},
      });
      const emissor2 = await criarEmissorNfseAdaptado({
        certificado: certAberto,
        leiauteEnvio: 'sim-20260727',
        store: store2,
        relogio,
        transporte: () => criarSimTransporteContratoReal(sim, { certificadoDoCliente: idSim.titular.der }),
        aoDecidir: async () => {},
      });

      const p1 = emissor1.emitir('obrigacao-4', montarEntrada('3004'));
      // Pequena espera para garantir que emissor1 adquiriu a trava
      await new Promise((r) => setTimeout(r, 20));
      await assert.rejects(
        () => emissor2.emitir('obrigacao-4', montarEntrada('3004')),
        ErroTransmissaoEmAndamento,
        'Tentativa concorrente deve ser bloqueada pela trava antes de montar ou enviar',
      );
      const r1 = await p1;
      assert.equal(r1.tipo, 'autorizado');
      assert.equal(sim.inspecao.nfses().length, 1);

      // Subcaso 4b: Fencing quando a trava de A vence e B assume antes de A terminar
      const relogioMutavel = {
        atual: new Date('2026-12-01T15:10:00-03:00').getTime(),
        agora() {
          return new Date(this.atual);
        },
      };
      const storeFenceA = criarFileTransmissaoStore(path.join(tmpDir, 'c4-fence.json'), relogioMutavel);
      const storeFenceB = criarFileTransmissaoStore(path.join(tmpDir, 'c4-fence.json'), relogioMutavel);
      const simFence = criarSimPadrao(relogio, idSim.servidor.assinador);
      let bRodouDuranteVooDeA = false;
      const emissorFenceA = await criarEmissorNfseAdaptado({
        certificado: certAberto,
        leiauteEnvio: 'sim-20260727',
        store: storeFenceA,
        relogio: relogioMutavel,
        trava: { prazoMs: 500, renovarACadaMs: 0 },
        transporte: () =>
          criarSimTransporteContratoReal(simFence, {
            certificadoDoCliente: idSim.titular.der,
            interceptor: async (ctx, next) => {
              const res = await next(ctx.request);
              if (!bRodouDuranteVooDeA && ctx.metodo === 'POST') {
                // Avança o relógio além do prazo da trava e simula outro worker assumindo a trava
                relogioMutavel.atual += 1000;
                const travaB = await storeFenceB.travar('nfse', 'obrigacao-4b', 5000);
                assert.ok(travaB !== undefined, 'Processo B deve assumir trava vencida');
                bRodouDuranteVooDeA = true;
              }
              return res;
            },
          }),
        aoDecidir: async () => {
          throw new Error('A não pode chamar aoDecidir após perder a trava!');
        },
      });
      await assert.rejects(
        () => emissorFenceA.emitir('obrigacao-4b', montarEntrada('3005')),
        ErroTravaPerdida,
        'Processo A que perdeu a trava deve falhar no fencing antes de persistir desfecho',
      );
      await emissor1.fechar();
      await emissor2.fechar();
      await emissorFenceA.fechar();
      console.log('4. Tentativas concorrentes (lock ErroTransmissaoEmAndamento + fencing ErroTravaPerdida): PASS');
    }

    // ------------------------------------------------------------------------
    // Cenário 5: Reenvio da mesma obrigação fiscal (ja-guardado, E0014 idêntica e E0014 divergente)
    // ------------------------------------------------------------------------
    {
      const sim = criarSimPadrao(relogio, idSim.servidor.assinador);
      const dbPath = path.join(tmpDir, 'c5-reenvio.json');
      const store = criarFileTransmissaoStore(dbPath, relogio);
      const guardadas = new Set<string>();

      const emissor = await criarEmissorNfseAdaptado({
        certificado: certAberto,
        leiauteEnvio: 'sim-20260727',
        store,
        relogio,
        transporte: () => criarSimTransporteContratoReal(sim, { certificadoDoCliente: idSim.titular.der }),
        aoDecidir: async (reg) => {
          guardadas.add(reg.ref);
        },
        jaGuardado: (reg) => guardadas.has(reg.ref),
      });

      // 5a. Queda depois de `aoDecidir` guardar localmente (simulado gravando no store + marcando guardadas):
      sim.injetarFalha({ tipo: 'derrubar', fase: 'depois' }, { rota: 'emitir', vezes: 1 });
      sim.injetarFalha({ tipo: 'derrubar', fase: 'antes' }, { rota: 'consultarDps', vezes: 1 });
      const pend5a = await emissor.emitir('obrigacao-5a', montarEntrada('3006'));
      assert.equal(pend5a.tipo, 'pendente');
      // Simula integrador que já tinha persistido a nota por outro caminho antes de retomar:
      guardadas.add('obrigacao-5a');
      const retomadoJaGuardado = await emissor.retomar('obrigacao-5a');
      assert.equal(retomadoJaGuardado?.tipo, 'ja-guardado');
      assert.equal(sim.inspecao.nfses().length, 1);

      // 5b. Novo `ref` tentando reenviar o MESMO nDPS com mesmo conteúdo -> SEFIN retorna E0014 -> recupera nota via /dps/{id42}
      // Para gerar EXATAMENTE os mesmos bytes assinados (mesmo DigestValue), usamos relógio fixo idêntico:
      const relogioDeterministico = { agora: () => new Date('2026-12-01T15:20:00-03:00') };
      const storeDet1 = criarFileTransmissaoStore(path.join(tmpDir, 'c5b-1.json'), relogioDeterministico);
      const storeDet2 = criarFileTransmissaoStore(path.join(tmpDir, 'c5b-2.json'), relogioDeterministico);
      const simDet = criarSimPadrao(relogio, idSim.servidor.assinador);
      const emDet1 = await criarEmissorNfseAdaptado({
        certificado: certAberto,
        leiauteEnvio: 'sim-20260727',
        store: storeDet1,
        relogio: relogioDeterministico,
        transporte: () => criarSimTransporteContratoReal(simDet, { certificadoDoCliente: idSim.titular.der }),
        aoDecidir: async () => {},
      });
      const emDet2 = await criarEmissorNfseAdaptado({
        certificado: certAberto,
        leiauteEnvio: 'sim-20260727',
        store: storeDet2,
        relogio: relogioDeterministico,
        transporte: () => criarSimTransporteContratoReal(simDet, { certificadoDoCliente: idSim.titular.der }),
        aoDecidir: async () => {},
      });
      const rOrig = await emDet1.emitir('obrigacao-5b-orig', montarEntrada('3007', '150.00'));
      assert.equal(rOrig.tipo, 'autorizado');
      const rReenvioIdentico = await emDet2.emitir('obrigacao-5b-dup', montarEntrada('3007', '150.00'));
      assert.equal(rReenvioIdentico.tipo, 'autorizado');
      assert.equal(rReenvioIdentico.protocolo.chaveAcesso, rOrig.protocolo.chaveAcesso);
      assert.equal(simDet.inspecao.nfses().length, 1);

      // 5c. Tentativa de reutilizar o MESMO nDPS (3007) com valor DIFERENTE (R$ 999.00) -> E0014 -> DIVERGENTE!
      const storeDet3 = criarFileTransmissaoStore(path.join(tmpDir, 'c5c.json'), relogioDeterministico);
      const emDet3 = await criarEmissorNfseAdaptado({
        certificado: certAberto,
        leiauteEnvio: 'sim-20260727',
        store: storeDet3,
        relogio: relogioDeterministico,
        transporte: () => criarSimTransporteContratoReal(simDet, { certificadoDoCliente: idSim.titular.der }),
        aoDecidir: async () => {},
      });
      const rDivergente = await emDet3.emitir('obrigacao-5c-div', montarEntrada('3007', '999.00'));
      assert.equal(rDivergente.tipo, 'divergente', 'DigestValue diferente no mesmo nDPS deve sinalizar divergente');
      assert.equal(simDet.inspecao.nfses().length, 1);

      await emissor.fechar();
      await emDet1.fechar();
      await emDet2.fechar();
      await emDet3.fechar();
      console.log('5. Reenvio da mesma obrigação (ja-guardado, E0014 idêntica recuperada, E0014 divergente detectada): PASS');
    }

    // ------------------------------------------------------------------------
    // Cenário 6: Indisponibilidade temporária do governo (HTTP 503/502/500)
    // ------------------------------------------------------------------------
    {
      const sim = criarSimPadrao(relogio, idSim.servidor.assinador);
      const store = criarFileTransmissaoStore(path.join(tmpDir, 'c6-503.json'), relogio);
      let indisponivel = true;

      const emissor = await criarEmissorNfseAdaptado({
        certificado: certAberto,
        leiauteEnvio: 'sim-20260727',
        store,
        relogio,
        transporte: () =>
          criarSimTransporteContratoReal(sim, {
            certificadoDoCliente: idSim.titular.der,
            interceptor: async (ctx, next) => {
              if (indisponivel) {
                return {
                  status: 503,
                  cabecalhos: { 'content-type': 'text/plain' },
                  corpo: new TextEncoder().encode('Service Unavailable'),
                  texto: () => 'Service Unavailable',
                  tls: {
                    protocolo: undefined,
                    cifra: undefined,
                    retomada: undefined,
                    certificadoLocalCarregado: undefined,
                  },
                };
              }
              return next(ctx.request);
            },
          }),
        aoDecidir: async () => {},
      });

      const res503 = await emissor.emitir('obrigacao-6', montarEntrada('3008'));
      assert.equal(res503.tipo, 'pendente', 'HTTP 503 deve resultar em pendente (sem descartar bytes nem gerar novo nDPS)');
      assert.equal(res503.motivo, 'sem-resposta');
      const gravado = await store.ler('nfse', 'obrigacao-6');
      assert.ok(gravado !== undefined);
      assert.equal(extrairNdpsDeXml(gravado.xml), '3008');

      // Governo volta ao ar -> retomada conclui usando exatamente os mesmos bytes e o mesmo nDPS=3008
      indisponivel = false;
      const retomado = await emissor.retomar('obrigacao-6');
      assert.equal(retomado?.tipo, 'autorizado');
      assert.equal(extrairNdpsDeXml(retomado.proc), '3008');
      assert.equal(sim.inspecao.nfses().length, 1);
      await emissor.fechar();
      console.log('6. Indisponibilidade temporária do governo (HTTP 503 mantém pendente e conclui com mesmo nDPS): PASS');
    }

    // ------------------------------------------------------------------------
    // Cenário 7: Falha durante substituição (e105102) ou cancelamento (e101101)
    // ------------------------------------------------------------------------
    {
      const sim = criarSimPadrao(relogio, idSim.servidor.assinador);
      const store = criarFileTransmissaoStore(path.join(tmpDir, 'c7-subst-canc.json'), relogio);
      const emissor = await criarEmissorNfseAdaptado({
        certificado: certAberto,
        leiauteEnvio: 'sim-20260727',
        store,
        relogio,
        transporte: () => criarSimTransporteContratoReal(sim, { certificadoDoCliente: idSim.titular.der }),
        aoDecidir: async () => {},
      });

      // Emite nota 1 original
      const orig = await emissor.emitir('obrigacao-7-orig', montarEntrada('3009'));
      assert.equal(orig.tipo, 'autorizado');
      const chaveOrig = orig.protocolo.chaveAcesso;

      // 7a. Queda pós-autorização durante SUBSTITUIÇÃO (e105102)
      sim.injetarFalha({ tipo: 'derrubar', fase: 'depois' }, { rota: 'emitir', vezes: 1 });
      const subst = await emissor.substituir(
        'obrigacao-7-subst',
        montarEntrada('3010', '120.00', {
          chSubstda: chaveOrig,
          cMotivo: '05',
          xMotivo: 'Teste falha pos-processamento na substituicao',
        }),
      );
      assert.equal(subst.tipo, 'autorizado');
      const chaveSubst = subst.protocolo.chaveAcesso;
      assert.notEqual(chaveSubst, chaveOrig);
      assert.equal(sim.inspecao.nfses().length, 2, 'Deve existir exatamente 1 original + 1 substituta');
      const evSubst = await emissor.cliente.consultarEventos(chaveOrig, { tpEvento: '105102', nSeqEvento: 1 });
      assert.equal(evSubst.length, 1, 'Evento e105102 deve estar registrado na nota substituída');

      // 7b. Tentativa de cancelar nota JÁ SUBSTITUÍDA (E0840): não deve confundir 105102 com 101101!
      const cancNaSubstituida = await emissor.cancelar({
        chave: chaveOrig,
        cMotivo: '1',
        xMotivo: 'Tentativa indevida em nota ja substituida',
      });
      assert.equal(
        cancNaSubstituida.tipo,
        'recusado',
        'Nota com e105102 não pode ser reportada como cancelada via e101101 após E0840',
      );
      assert.equal(cancNaSubstituida.cStat, 'E0840');

      // 7c. Queda pós-registro durante CANCELAMENTO (e101101) da nota substituta -> recupera evento registrado!
      sim.injetarFalha({ tipo: 'derrubar', fase: 'depois' }, { rota: 'evento', vezes: 1 });
      const cancRecuperado = await emissor.cancelar({
        chave: chaveSubst,
        cMotivo: '1',
        xMotivo: 'Teste falha pos-registro no cancelamento',
      });
      assert.equal(cancRecuperado.tipo, 'registrado');
      assert.equal(cancRecuperado.recuperado, true);
      assert.equal(cancRecuperado.evento.tpEvento, '101101');

      // 7d. Reenvio de cancelamento na mesma nota (E0840 com e101101 existente) -> idempotente (`recuperado: true`)
      const cancRepetido = await emissor.cancelar({
        chave: chaveSubst,
        cMotivo: '1',
        xMotivo: 'Reenvio idempotente apos cancelamento',
      });
      assert.equal(cancRepetido.tipo, 'registrado');
      assert.equal(cancRepetido.recuperado, true);

      await emissor.fechar();
      console.log('7. Falhas durante substituição (e105102) e cancelamento (e101101 + E0840): PASS');
    }

    // Garantia adicional: recusa explícita de criação de emissor em produção
    await assert.rejects(
      () =>
        criarEmissorNfseAdaptado({
          certificado: certAberto,
          ambiente: 'producao' as never,
          store: criarFileTransmissaoStore(path.join(tmpDir, 'c8.json'), relogio),
          aoDecidir: async () => {},
        }),
      ErroDeConfiguracao,
    );

    console.log('\nTodos os 7 cenários de idempotência e recuperação distribuída PASSARAM!');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runSuite().catch((err) => {
  console.error('Falha na suíte de idempotência NFS-e:', err);
  process.exit(1);
});
