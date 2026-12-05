# Relatório Técnico — Etapa 0 (Auditoria Sinete + Consolidação PoC 1 + Prontidão das PoCs SP-First)

- **Data:** 01/12/2026
- **Última atualização:** 05/12/2026 (marco Hub UI: primeira NFS-e governamental pela UI do PetMi Hub — §5.1.1-B; Gate 0 permanece FECHADO)
- **Estratégia:** SP-first com infraestrutura fiscal própria (NFS-e Nacional direta via SEFIN/ADN + NFC-e 65 e NF-e 55 diretas via SEFAZ-SP), custo de provedores externos **`R$ 0/mês` e `R$ 0/documento`**.
- **Status Geral do Gate 0:** **EM ABERTO (FECHADO PARA AVANÇO À ETAPA 1) — PoC 1 governamental em Produção Restrita `PASS`; simulações e testes de idempotência/adapter `PASS`; PoCs 2 e 3 `--live` `BLOCKED`; validação contábil `PENDENTE`.**

> **Decisão de Produto DP-FISCAL-001 (APROVADA em 03/12/2026) + DA-01 (TRAVADA):** o Fiscal V1 será lançado com **NFS-e Nacional + NFC-e 65 em conjunto**; a **NF-e 55** fica para a segunda entrega comercial (V2), mas a **PoC 3 permanece como critério obrigatório do Gate 0** (homologação técnica ≠ disponibilidade comercial). Nenhum status, evidência ou critério deste relatório nem do Gate 0 (que segue **fechado**) foi relaxado. Ver [`HUB_FISCAL_V1_ROADMAP_E_DECISAO_PRODUTO.md`](HUB_FISCAL_V1_ROADMAP_E_DECISAO_PRODUTO.md) e [`HUB_FISCAL_AUDITORIA_HUB_ATUAL.md`](HUB_FISCAL_AUDITORIA_HUB_ATUAL.md).

| Frente | Ambiente Simulado (`--sim`) | Ambiente Governamental (`--live`) | Validação Contábil |
|---|---|---|---|
| **Etapa 0A — Auditoria Sinete (`sinete@0.8.0`)** | **PASS** | N/A | N/A |
| **Proteção contra produção (`guards.ts`)** | **PASS** (Node 20.19 / 22.17 / 24.3) | Ativa por construção no `--live` | N/A |
| **Schema NFS-e Produção Restrita `24/11/2026` (`1.01-20261124`)** | **PASS** (`test:schema:20261124`) | **PASS** (validado em Produção Restrita) | N/A |
| **Adapter NFS-e `GET /dps/{id42}` e Idempotência (7 cenários)** | **PASS** (`test:nfse:adapter` + `test:nfse:idempotency`) | `GET /dps/{id42}` e `e101101`/`e105102` validados `--live` | N/A |
| **PoC 1 — NFS-e Nacional (SEFIN + ADN)** | **PASS** | **PASS** harness (03/12) + **PASS Hub UI** (05/12) — §5.1.1 / §5.1.1-B | **PENDENTE** |
| **PoC 2 — NFC-e modelo 65 (SEFAZ-SP)** | **PASS** | **BLOCKED** (aguardando Parceiro Fundador SP: A1 + IE SP + CSC Homologação) | **PENDENTE** |
| **PoC 3 — NF-e modelo 55 + Devolução `finNFe=4` (SEFAZ-SP)** | **PASS** | **BLOCKED** (aguardando Parceiro Fundador SP: A1 + IE SP + chave NFC-e PoC 2 live) | **PENDENTE** |

**Aderência integral às restrições da Etapa 0:**
- Zero contratação de provedores fiscais externos.
- Zero emissões reais em produção (protegido por allowlist estrita de hosts, bloqueio de `<tpAmb>1</tpAmb>` inclusive dentro de GZip+Base64 e trava de ambiente `'homologacao'`).
- Zero alterações em código de produção (`backend/src/`, `packages/`, `apps/`, `backend/database_migrations/`, módulo Financeiro) — **Gate 0 permanece fechado**.
- Zero segredos, certificados `.pfx`/`.p12`, senhas, CSC ou XMLs/PDFs identificáveis versionados no Git (`experiments/fiscal-poc/out/` ignorado pelo `.gitignore`; identificadores neste relatório são sanitizados).

---

## 1. Schemas Oficiais Mais Recentes (conferido em 01/12/2026) vs `@sinete/schemas@0.3.0`

### 1.1 NFS-e Nacional — Pacote de Produção Restrita `24/11/2026` (ACHADO CRÍTICO)

- **Pacote oficial vigente em Produção Restrita:** **`esquemas-xsd-producao-restrita-20261124.zip`** (publicado no Portal Nacional NFS-e em 25/11/2026, correspondente ao **Release 2 da NT SE/CGNFS-e nº 009 v1.01**, implantado em Produção Restrita em **24/11/2026**).
- **Pacote de Produção (antes do Release 2):** `NFSe-ESQUEMAS_XSD-v1.01-20260209` (com migração planejada da NT 009 Release 1 para 01/12/2026; Release 2 segue em Produção Restrita antes de produção).
- **Mudanças estruturais relevantes em `20261124` (itens 2.9 a 2.14 da NT 009 v1.01):**
  1. **Mudança *breaking* na DPS:** os campos **`indDest` (agora obrigatório em toda DPS)** e **`dest`** saíram de dentro de `<IBSCBS>` e migraram diretamente para a raiz de `<infDPS>` (logo após `<toma>`).
  2. Novo campo `verCalcIBSCBS` no XML da NFS-e devolvido pela SEFIN Nacional.
  3. Refatoração de `comExt` (`vServMoeda` → `vFatura`; `nDI`/`nRE` → `nDUIMP`/`nDUE`) e inclusão de `vAjusteBCIBSCBSComExt`.
  4. Novas validações de endereço (especialmente subitem 17.05), identificação de município em `atvEvento` e **disponibilização de Procuração e Alternância de Perfis em Produção Restrita** (além de novas rotas no ADN de parâmetros municipais).
- **Situação atual em `@sinete/schemas@0.3.0`:** inclui apenas `nfse/1.01-20260209` e `nfse/1.01-20260727` (onde `finNFSe`/`indDest` ainda ficam dentro de `<IBSCBS>`). Verificado em 01/12/2026: `sinete@0.8.0` é a versão mais recente no npm e o último commit upstream (`sinete-dev/sinete@f2bf6cb`, 09/11/2026) ainda não inclui `20261124`.
- **Resolução implementada e validada no laboratório (`experiments/fiscal-poc/`):**
  - Baixado o pacote oficial `esquemas-xsd-producao-restrita-20261124.zip` (SHA-256 `1ca83c1a7929f6d5684c9a17700fe3d3a375e4ea12b7ccb832bfc369768902c0`) em `experiments/fiscal-poc/schemas-src/nfse/1.01-20261124/` com `SOURCE.md` contendo os SHA-256 de todos os 10 XSDs.
  - Gerado deterministicamente `experiments/fiscal-poc/src/nfse-20261124/schema-1.01-20261124.ts` (95 tipos complexos, 131 descritores simples, 37 patterns validados) usando o mecanismo oficial `tools/xsd-codegen` da Sinete (`f2bf6cb`, preservando `LICENSE.sinete-apache-2.0` e `NOTICE.sinete`).
  - Criado o builder isolado `experiments/fiscal-poc/src/nfse-20261124/build-dps-20261124.ts` com validação XSD estrita ativa (`validarRaiz(DPSElement, xml)` nunca desabilitada) cobrindo todas as mudanças estruturais reais confirmadas no XSD `20261124`: `finNFSe`, `indDest` e `dest` na raiz de `<infDPS>`; `CST` e `cClassTrib` promovidos diretamente para `<IBSCBS><valores><trib>` (com `<gIBSCBS>` opcional); `vAjusteBC` substituindo `vDedRed`; suporte a `bensMoveis` e `condominios`; e `TCInfoPessoa.xNome` opcional.
  - Validado via `npm run test:schema:20261124` (**PASS**, 7/7 cenários, incluindo verificação criptográfica `conferirAssinatura`, `<dest>`, `<subst>`, compatibilidade de `pedRegEvento` `e101101`, bloqueio de `ambiente: 'producao'` e prova negativa de que uma DPS `20260727` é rejeitada pelo validador estrito `20261124`).
  - Criado o assistente interativo macOS `experiments/fiscal-poc/src/poc1-ladybug-interactive.ts` (`npm run poc:1:ladybug`), pronto para a execução local com o `.pfx` da Ladybug Labs em memória (sem instalação no Acesso às Chaves do macOS).

### 1.2 NF-e (modelo 55) e NFC-e (modelo 65) — Pacote `PL_010h v1.03`

- **Pacote oficial vigente:** **`PL_010h v1.03`** (publicado em **13/11/2026** no Portal Nacional da NF-e: `nfe_v4.00.xsd`, `leiauteNFe_v4.00.xsd`, `tiposBasico_v4.00.xsd`, `DFeTiposBasicos_v1.00.xsd`, `xmldsig-core-schema_v1.01.xsd`).
- **Notas Técnicas incorporadas no `PL_010h`:**
  - **NT 2025.002 v1.50+ (RTC):** grupos IBS/CBS/IS e monofásico.
  - **NT 2026.004 v1.01:** CNPJ alfanumérico (`TCnpjVar`, `Id` de NF-e/eventos/inutilização).
  - **NT 2026.005 v1.00 (Simples Nacional na Reforma):** `tpRegimeIBSCBS`, `cAtivSN` (dentro de `<prod>` após `indTot`), `gTribSN` nos totais (`W59h`) e evento `412140` — entrada em produção prevista para **14/12/2026** (obrigatoriedade IBS/CBS para Simples Nacional NF-e/NFC-e em **01/03/2027**, Ato Conjunto RFB/CGIBS nº 7/2026).
  - **NT 2026.006 v1.01 (Split Payment / Vínculo de Pagamento):** grupo `YC` / `gPgtoVinc` e evento `110300` — produção adiada para **14/12/2026**.
  - **NT 2026.008 v1.01:** `vUnComLiq` / `vProdLiq` / `vProdLiqTot` e `ICMSPrevistoPagtoAntecip` — produção em **14/12/2026**.
  - **NT 2026.010 v1.00:** DANFE exibindo IBS/CBS/IS e CRT — produção em **01/12/2026** (**já suportado por `@sinete/da@0.4.0`**).
- **Situação atual em `@sinete/schemas@0.3.0`:** exporta `nfe/PL_010e` e **`nfe/PL_010f`** (**não** inclui `PL_010h`).
- **Impacto prático imediato vs médio prazo:** como os novos campos do `PL_010h` (`cAtivSN`, `tpRegimeIBSCBS`, `gTribSN`, `gPgtoVinc`, `vProdLiq`) são opcionais no XSD, XMLs gerados sob `PL_010f` continuam validando estruturalmente contra `PL_010h` para as PoCs 2 e 3 hoje; porém **a atualização para `PL_010h` é obrigatória antes de 01/03/2027** (quando o Simples Nacional passa a exigir campos da NT 2026.005 em NF-e/NFC-e).

---

## 2. Como Atualizar os Schemas da `sinete` Sem Depender de Release do Mantenedor

A inspeção do repositório público `sinete-dev/sinete` (`Apache-2.0`) confirmou que o projeto já inclui o gerador determinístico completo de schemas em **`tools/xsd-codegen/`** (pipeline `XSD oficial -> IR JSON -> módulo TypeScript com tipos + descritores de validação em runtime`, com verificação de SHA-256 dos arquivos originais e `diff.ts` semântico).

### Fluxo autônomo em 4 passos (via fork interno sob `Apache-2.0`)

1. **Fork interno mantido pela Ladybug Labs** (preservando `LICENSE` e `NOTICE` conforme `Apache-2.0`).
2. **Ingestão do XSD oficial:** colocar o zip oficial sem alterações em `tools/xsd-codegen/xsd/<doc>/<versao>/` (ex.: `xsd/nfe/PL_010h/` ou `xsd/nfse/1.01-20261124/`) junto de `SOURCE.md` com URL oficial, data de publicação e SHA-256 de cada arquivo.
3. **Regeneração determinística:**
   - Registrar o novo módulo em `tools/xsd-codegen/src/modules.ts` e a data/ambiente de vigência em `packages/schemas/src/data/vigencia.json`.
   - Executar `bun run --cwd tools/xsd-codegen gen` e auditar o diff semântico via `bun tools/xsd-codegen/src/diff.ts`.
4. **Ajuste de builder quando a mudança for *breaking* (caso `20261124` e NT 2026.005):**
   - Para **`PL_010h`**: adicionar os novos campos opcionais (`cAtivSN`, `tpRegimeIBSCBS`, `gTribSN`, `gPgtoVinc`) em `packages/nfe/src/model.ts` e `packages/nfe/src/build/` respeitando a ordem exata do XSD.
   - Para **`nfse/1.01-20261124`**: ajustar `packages/nfse/src/build.ts` para emitir `indDest` e `dest` diretamente em `<infDPS>` (após `<toma>`) quando o módulo vigente for `1.01-20261124`, mantendo suporte ao leiaute anterior (`1.01-20260727` / `1.01-20260209`) por tabela de vigência (ambiente × data).
5. **Consumo interno sem bloqueio de npm público:** publicar tarballs versionados ou pacotes escopados em registry privado (ex.: GitHub Packages da organização) e, quando fizer sentido, abrir PR upstream (respeitando DCO `Signed-off-by` do projeto).

### Alternativa tática para a Etapa 0 (se a PoC 1 `--live` bater em `E1235`)

Se durante a PoC 1 `--live` a Produção Restrita confirmar rejeição `E1235` por causa do `indDest` do pacote `20261124` antes de montar o fork completo, pode-se:
- (a) gerar o fork mínimo de `@sinete/schemas` + `@sinete/nfse` com `tools/xsd-codegen` (caminho preferido, pois já comprova na prática a autonomia operacional do PetMi para NTs de 2027); ou
- (b) validar o XML contra os XSDs oficiais `esquemas-xsd-producao-restrita-20261124.zip` com um adaptador isolado no harness antes de assinar — **nunca** como gambiarra definitiva em produção.

---

## 3. Validação no Runtime Efetivamente Utilizado pelo Railway (Item 6)

### 3.1 Runtime real medido no Railway (`staging`, inspeção somente-leitura via `railway logs --build`)

- **Builder:** `Railpack 0.44.0` (`ghcr.io/railwayapp/railpack-builder:mise-2026.11.12` / `railpack-runtime:mise-2026.11.12`, Linux com `apt` + `mise`).
- **Versão exata do Node em execução no Railway hoje:** **`node 22.23.5`** (major **Node 22 LTS**).
- **Comandos de build/start no Railway:** `npm install` → `npm run build --workspace=backend` → `npm start --workspace=backend`.
- **Compatibilidade com `sinete@0.8.0` (`engines.node: "^20.19.0 || >=22.12.0"`):** o runtime atual do Railway (**`22.23.5`**) **já atende integralmente** aos requisitos de `sinete`, incluindo suporte nativo a `require(esm)` e `tls.getCACertificates` (Node 22.15+).
- **Observação para Etapa 1 (sem alterar nada agora):** `backend/package.json` ainda declara `"engines": { "node": ">=20" }` e o Railpack exibe alerta para fixar explicitamente a versão do Node/package manager — na Etapa 1, recomendar fixar `"engines": { "node": ">=22.12.0" }` (ou `mise`/`.node-version`) e isolar `sinete` em pacote interno ESM (`packages/fiscal-engine/` com `moduleResolution: NodeNext`) para resolver o `TS2307` do `backend/tsconfig.json` (`moduleResolution: node`).

### 3.2 Resultados empíricos multi-Node no harness (`experiments/fiscal-poc/`)

| Runtime testado | `typecheck` | `test:guards` | `audit:sinete` (`require(esm)` CJS) | `poc:all:sim` (PoCs 1, 2 e 3) |
|---|---|---|---|---|
| **Node `v22.17.0`** (mesmo major LTS do Railway `22.23.5`) | **PASS** | **PASS** | **PASS** | **PASS** (simulação) |
| **Node `v20.19.5`** (piso mínimo de `engines` da `sinete`) | **PASS** | **PASS** | **PASS** | **PASS** (simulação) |
| **Node `v24.3.0`** (padrão local) | **PASS** | **PASS** | **PASS** | **PASS** (simulação) |

*Nota operacional:* o daemon Docker local não estava ativo nesta estação; portanto, a validação de handshake mTLS real em container Linux (OpenSSL 3 / CA store do Debian/Railpack) contra os hosts reais da SEFIN Nacional e SEFAZ-SP fica registrada como etapa complementar obrigatória na execução `--live`.

---

## 4. Proteção Explícita Contra Uso Acidental de Produção (Item 8)

Implementada em `experiments/fiscal-poc/src/guards.ts` e aplicada em todas as PoCs (`carregarIdentidadeLive` e fluxos `--sim`), validada por `npm run test:guards` (**PASS** em Node 20.19, 22.17 e 24.3):

1. **Ambiente fixado no código:** `ambiente: 'homologacao'` está hardcoded em `poc1`, `poc2` e `poc3` (nenhuma variável de ambiente consegue selecionar produção).
2. **Allowlist estrita de hosts + denylist explícita de produção:**
   - Permitidos em `--live`: **exclusivamente** `sefin.producaorestrita.nfse.gov.br`, `adn.producaorestrita.nfse.gov.br`, `homologacao.nfce.fazenda.sp.gov.br` e `homologacao.nfe.fazenda.sp.gov.br`.
   - Permitidos em `--sim`: **exclusivamente** `sefaz-sim.invalid`.
   - Bloqueados explicitamente (`ErroBloqueioProducao` antes de abrir qualquer socket): `sefin.nfse.gov.br`, `adn.nfse.gov.br`, `nfce.fazenda.sp.gov.br`, `nfe.fazenda.sp.gov.br` e qualquer host fora da allowlist.
3. **Inspeção de payload `<tpAmb>1</tpAmb>` antes da rede:** inspeciona tanto XML SOAP direto (NF-e/NFC-e) quanto payloads JSON GZip+Base64 (`dpsXmlGZipB64` / `pedidoRegistroEventoXmlGZipB64` da NFS-e Nacional), abortando imediatamente se detectar `<tpAmb>1</tpAmb>` mesmo apontando para host de homologação.
4. **Trava de localização do PFX:** `carregarIdentidadeLive` recusa executar se `POC_PFX_PATH` apontar para dentro do diretório do repositório Git.

---

## 5. Checklists Separados de Pré-Requisitos por PoC Live (Item 3) + Uso do CNPJ da Ladybug Labs (Item 4)

As 3 PoCs foram desacopladas em loaders independentes (`loadLiveConfigNfse`, `loadLiveConfigNfce`, `loadLiveConfigNfe`) e scripts separados (`npm run poc:1:nfse:live`, `npm run poc:2:nfce:live`, `npm run poc:3:nfe:live`).

### 5.1 PoC 1 — NFS-e Nacional Produção Restrita (`npm run poc:1:nfse:live`)

- **NÃO exige** Inscrição Estadual (IE), **NÃO exige** credenciamento SEFAZ-SP e **NÃO exige** CSC de NFC-e.
- **Pré-requisitos:**
  - [ ] Certificado **e-CNPJ A1** válido (`.pfx`/`.p12`) armazenado **fora do repositório Git** (ex.: `~/.local/petmi-fiscal-homolog/`).
  - [ ] Acesso/cadastro ativo no ambiente de **Produção Restrita** do Portal Nacional NFS-e para o CNPJ emissor.
  - [ ] Município do emissor aderente/parametrizado no ADN (validado no passo 1 via `/parametrizacao/{cMun}/convenio`) **ou** empresa optante pelo Simples Nacional (Resolução CGSN 191/2026).
  - [ ] Código de tributação nacional (`POC_CTRIB_NAC`, 6 dígitos) compatível com o CNAE/IM do CNPJ usado no teste.
  - [ ] Variáveis obrigatórias: `POC_PFX_PATH`, `POC_CNPJ`, `POC_CMUN`, `POC_CTRIB_NAC` (+ senha via `POC_PFX_PASSWORD_FILE` chmod 600 ou prompt oculto no terminal).
  - [ ] Variáveis opcionais: `POC_IM`, `POC_CTRIB_MUN`, `POC_CNBS`, `POC_OP_SIMP_NAC` (`3`=Simples ME/EPP, `2`=MEI, `1`=Regime Normal), `POC_REG_AP_TRIB_SN`, `POC_PALIQ_ISSQN`, `POC_XDESC_SERV`, `POC_VSERV`, `POC_INCLUIR_IBSCBS`.

#### 5.1.1 Resultados comprovados — execução live em Produção Restrita (03/12/2026)

Execução realizada com o assistente interativo `npm run poc:1:ladybug` e o e-CNPJ A1 da Ladybug Labs (CNPJ sanitizado `62.***.***/0001-00`, válido até `03/11/2027`), exclusivamente em **Produção Restrita (`tpAmb=2`)**, schema `nfse/1.01-20261124`, código de município emissor `cMun=3513009` (Cotia/SP), `opSimpNac=3` (ME/EPP), `regApTribSN=1` (DAS) e `incluirIbsCbs=false`. Consulta ao ADN Produção Restrita confirmou convênio ativo (`aderenteAmbienteNacional: true`, `aderenteEmissorNacional: true`, `aderenteMAN: false`, `situacaoEmissaoPadraoContribuintesRFB: 1`) e alíquota municipal vigente de `2,00%` (`incidencia: SIM`, início `17/11/2025`).

> *Nota de sanitização:* Os arquivos completos gerados durante a sessão (`experiments/fiscal-poc/out/poc1-ladybug-*.xml`, `*.pdf` e `*-report.json`) ficam exclusivamente na estação local sob `.gitignore`. Este documento registra apenas identificadores sanitizados e resultados técnicos.

| Etapa | Resultado | Evidência (sanitizada) |
|---|---|---|
| Montagem da DPS + assinatura XMLDSig + validação XSD `1.01-20261124` | **PASS** | `DPS` com `Id` de 45 posições (`"DPS"` + 42 chars), `4.797 bytes`, `alertas: []` |
| Emissão `POST /nfse` (SEFIN Produção Restrita) | **PASS** | NFS-e nº `2` autorizada (`chave`: `3513009...000002...92645`), `9.474 bytes` |
| Consulta `GET /nfse/{chave}` | **PASS** | XML autorizado retornado (`9.474 bytes`, `cStat` regular) |
| Recuperação de envio sem resposta (`UNKNOWN`) | **PASS** | Chave recuperada via `GET /dps/{id}` usando identificador de **42 posições** (sem prefixo `"DPS"`); `semDuplicidade: true` |
| DANFSe v2 (PDF local, sem ADN) | **PASS** | `12.297 bytes` (`poc1-ladybug-danfse-autorizada-live.pdf`) |
| Substituição (`e105102`) | **PASS** | NFS-e nº `2` substituída pela NFS-e nº `3` (`chave`: `3513009...000003...50507`), `1` evento `105102` confirmado |
| Cancelamento (`e101101`, `cMotivo=1`) da nota nº `3` | **PASS** | Evento `EVT3513009...000003...101101001` registrado e consultado (`1` evento); DANFSe cancelada gerada (`12.341 bytes`) |
| Emissão + cancelamento (`e101101`, `cMotivo=1`) da nota nº `1` (rodada anterior) | **PASS** | Emitida (`R$ 1,00`) e cancelada em seguida (`EVT3513009...000001...101101001`, `1` evento consultado em `out/poc1-cancelamento-nota1-report.json`) |

**Estado final comprovado das notas de teste em Produção Restrita:**
- **Nota nº `1`:** **Cancelada** (`e101101`).
- **Nota nº `2`:** **Substituída** (`e105102`, vinculada à nota nº `3` via `<chSubstda>`).
- **Nota nº `3`:** **Cancelada** (`e101101`).
- **Saldo final de notas ativas da PoC 1:** **0 (zero)**.

**Correções e achados técnicos registrados durante a PoC 1:**

| # | Problema observado durante a PoC 1 | Causa raiz identificada | Correção aplicada no harness isolado e status |
|---|---|---|---|
| **1** | Erro de schema na Produção Restrita (`indDest` / estrutura `20261124`) | `@sinete/schemas@0.3.0` só inclui até `nfse/1.01-20260727`; Produção Restrita opera com `esquemas-xsd-producao-restrita-20261124.zip` | Gerado `schema-1.01-20261124.ts` via `tools/xsd-codegen` + builder `build-dps-20261124.ts` com validação XSD estrita (`test:schema:20261124` **PASS** + comprovado `--live`). |
| **2** | Rejeição de XSD em `TSDec2V2` / `TSDec1V2` / `TSDec15V2` (ex.: `pTotTribSN = "6.0"`) | O tipo simples `TSDec2V2` exige exatamente duas casas decimais (`\d+\.\d{2}`), rejeitando `"6"`, `"6.0"` ou vírgula `"6,00"` | Implementada função `normalizarDecimalXsd` em `build-dps-20261124.ts` e normalização/validação prévia em `poc1-ladybug-interactive.ts` (coberto pelo cenário 3b de `test:schema:20261124`). |
| **3** | Falha em geração de `nDPS` fora da faixa/padrão numérico | Formato `TSNum15` (1 a 15 dígitos numéricos) e conversão segura no builder | Padronizada geração numérica segura (`1..15` dígitos) e validação estrita no builder `20261124`. |
| **4** | Rejeição `E0041` na primeira tentativa de emissão | `cLocEmi` enviado (`3550308`) divergia do município cadastral do CNPJ da Ladybug na RFB (`3513009`) | Removido o valor padrão enganoso `3550308` em `poc1-ladybug-interactive.ts`; prompt agora exige código IBGE de 7 dígitos correspondente ao cadastro RFB do CNPJ. |
| **5** | HTTP `400` (`Identificador de DPS inválido`) ao recuperar `UNKNOWN` via `consultarDps` da Sinete | Contrato oficial de `GET /dps/{id}` exige **42 posições** (sem `"DPS"`), mas `@sinete/nfse@0.4.1` exige e envia **45 posições** (`DPS...`) e `@sinete/sefaz-sim@0.4.1` mascara o erro indexando 45 posições | Substituído o fallback pontual (`consultarChavePeloId42`) pelo adapter isolado `src/nfse-20261124/nfse-adapter.ts` (`test:nfse:adapter` **PASS**). Correção upstream documentada como necessária (ver §5.1.2). |

**Limites desta comprovação:**
- Prova integralmente a **infraestrutura técnica governamental** da NFS-e Nacional (mTLS, XSD `20261124`, XMLDSig, `POST /nfse`, `GET /nfse/{chave}`, `GET /dps/{id42}`, DANFSe v2, substituição `e105102` e cancelamento `e101101`) em Produção Restrita, sem provedores externos.
- **Não prova** a parametrização tributária do negócio PetMi. O teste usou `cTribNac=080201` informado no assistente interativo; a definição final de `cTribNac`, `cTribMun`, NBS 2.0, alíquotas e regras IBS/CBS para serviços veterinários e pet permanece **PENDENTE de validação contábil**.
- O **Gate 0 permanece fechado (EM ABERTO)**; PoCs 2 e 3 continuam **BLOCKED** até execução `--live` com Parceiro Fundador de São Paulo.

---

#### 5.1.1-B Resultados comprovados — primeira NFS-e pela UI do PetMi Hub (05/12/2026)

> **Marco `DEV-FISCAL-001`:** emissão governamental via UI Documentos do Hub (não é o harness `experiments/fiscal-poc/`). A1 **efêmero** via env (`HUB_FISCAL_HOMOLOG_PFX_*`), **sem** INSERT no vault. Gate 0 **FECHADO**. Fatia 5 **BLOQUEADA**. `tpAmb=1` **bloqueado**.

| Etapa | Resultado | Evidência (sanitizada) |
|---|---|---|
| Autorização UI (`POST .../homologation/nfse/issue`) | **PASS** | `documentId` `6f0b0d28-9b7c-…`; série/`nDPS` `1/199607`; chave mascarada `…00426127358127010` |
| Persistência identidade-antes-HTTP | **PASS** | Outbox `succeeded`, fencing `1`; obrigação/documento gravados antes do HTTP SEFIN |
| Reinício real da API | **PASS** | Processo reiniciado; documento recuperável no Preprod sem nova identidade |
| Recuperação UNKNOWN (UI `recover`) | **PASS** | `recovered: true`, `newIdentityCreated: false` |
| Downloads XML + DANFSe | **PASS** | XML ~9,4 KB; DANFSe PDF ~12 KB |
| Cancelamento UI (`e101101`) | **PASS** | Documento `cancelled` / `cancel_authorized` |
| Vault / produção | **PASS (restrições)** | Blobs reais = **0**; Gate 0 fechado; Fatia 5 bloqueada |

**Limites:** não fecha Gate 0; não valida parametrização tributária PetMi; substituição UI e suíte de concorrência Hub↔SEFIN seguem em consolidação pós-marco.

---

#### 5.1.2 Investigação Oficial e Correção do Contrato `GET /dps/{id}`

**Contrato oficial investigado:**
- **Especificação OpenAPI oficial (`SefinNacional v1`):** expõe a rota `GET /dps/{id}`, onde `id` é string `"Identificador do DPS"` com respostas `200`, `400` (*"Identificador de DPS inválido"*), `404` (*"DPS não encontrada"*), `500` e `503`.
- **Manuais oficiais do Sistema Nacional NFS-e** (*Manual de Integração dos Contribuintes via API v1.2* §1.4.1–1.4.2 e `prod-res-manual-municipios-emissor-publico-api-snnfse-v1-2-20261123.pdf` §1.3.1–1.3.2):
  - **No XML (`<infDPS Id="...">`, tipo `TSIdDPS`):** o atributo `Id` possui **45 posições** = `"DPS"` (3 chars) + `cLocEmi(7)` + `tpInsc(1)` + `inscricao(14)` + `serie(5)` + `nDPS(15)`.
  - **Na API REST (`GET /dps/{id}`):** o parâmetro de caminho `{id}` é explicitamente composto pelas **42 posições numéricas/alfanuméricas sem o prefixo `"DPS"`**.

**Causa raiz da incompatibilidade:**
1. **`@sinete/nfse@0.4.1` (`src/client.ts:399-411` e `544`):** `consultarDps` valida o identificador com regra de **45 caracteres começando por `"DPS"`** e envia `GET /dps/DPS<42_posições>`, causando **HTTP 400** no servidor real da SEFIN Nacional (e fazendo `resolverEnvioSemResposta` falhar por `ErroRespostaInvalida` em cenários `UNKNOWN`).
2. **`@sinete/sefaz-sim@0.4.1` (`src/nfse/sim.ts:619-632`):** o simulador indexa `porDps` pelo atributo `Id` completo de **45 posições**, aceitando `GET /dps/DPS...` com HTTP 200 e **mascarando a incompatibilidade** durante todos os testes `--sim`.

**Correção implementada no adapter isolado (`experiments/fiscal-poc/src/nfse-20261124/nfse-adapter.ts`):**
- `normalizarIdDpsConsulta(id)`: aceita entrada canônica de **42 posições** ou **45 posições** (`DPS...`), valida estritamente o formato de cada segmento (IBGE 7, tipo inscrição `1`/`2`, CNPJ/CPF zero-padded 14 chars — inclusive compatível com CNPJ alfanumérico, série 5, nDPS 15) e devolve `{ idDps45, idConsulta42 }`.
- `consultarDpsContratoOficial` e `criarClienteNfseAdaptado`: enviam **exclusivamente 42 posições sem `"DPS"`** na URL `GET /dps/{idConsulta42}`, tratando `404` como `undefined` e `200` com validação de `lerChaveNfse(chaveAcesso)`.
- `resolverEnvioSemRespostaAdaptado`: consulta `GET /dps/{id42}`, compara `DigestValue` (retornando `'concluida'`, `'divergente'` ou `'reenviar'` mantendo os mesmos bytes assinados) e impede criação de novo `nDPS`.
- `criarSimTransporteContratoReal`: wrapper sobre `@sinete/sefaz-sim` usado nos testes que reproduz fielmente o comportamento real da SEFIN (retorna **HTTP 400** se a URL contiver `/dps/DPS...` e **HTTP 200** apenas com `/dps/{id42}`).
- **Testes de regressão (`npm run test:nfse:adapter` — PASS):** comprovam normalização 45↔42 (CNPJ, CPF e CNPJ alfanumérico), rejeição de 7 formatos inválidos, reprodução do HTTP 400 do cliente bruto, sucesso com HTTP 200 no adapter, tratamento de 404, recuperação sem duplicidade via `resolverEnvioSemRespostaAdaptado` e preservação integral da trava `guards.ts` (`ErroBloqueioProducao`).

**Necessidade de correção upstream (`sinete-dev/sinete`):**
- **SIM, correção upstream é necessária** antes da adoção produtiva sem adaptador. Os dois pontos a reportar/corrigir em `sinete-dev/sinete` são:
  1. `@sinete/nfse` (`consultarDps` e `resolverEnvioSemResposta`): aceitar 42 ou 45 chars na API JS, mas normalizar e transmitir **sempre 42 posições (sem `"DPS"`)** na requisição HTTP `GET /dps/{id}`.
  2. `@sinete/sefaz-sim` (`src/nfse/sim.ts`): alinhar a rota simulada `/dps/:id` e o índice `porDps` para esperar **42 posições** e responder HTTP 400 caso receba o prefixo `"DPS"`, evitando falsa sensação de compatibilidade em testes locais.
- Enquanto a correção upstream não é lançada (ou incorporada no fork interno na Etapa 1), o adapter `nfse-adapter.ts` + `criarEmissorNfseAdaptado` neutralizam o defeito no laboratório.

---

#### 5.1.3 Idempotência e Recuperação de Falhas Distribuídas

**Separação explícita de escopo:**
- **Retomada operacional de nota já autorizada** (`npm run poc:1:ladybug:retomar` / `npm run poc:1:cancelar-nota`): utilitário de sessão para consultar `GET /dps/{id42}`, gerar DANFSe ou cancelar uma NFS-e que já possui XML salvo localmente em `out/`. Não exercita trava distribuída nem quedas intermediárias.
- **Suíte completa de falhas distribuídas** (`npm run test:nfse:idempotency` em `experiments/fiscal-poc/src/nfse-20261124/test-idempotency-nfse.ts`): usa `criarEmissorNfseAdaptado` (`TransmissaoStore` persistente em arquivo JSON `FileTransmissaoStore` com token de trava, lease/renovação e fencing, além de `retomarPendentes`).

**Regra invariante:** quando o desfecho de uma transmissão for `UNKNOWN` (timeout, queda de rede, HTTP 5xx ou crash de processo), **nunca** é gerada uma nova identidade fiscal (`nDPS` ou nova assinatura). Os bytes XML assinados são gravados em store persistente **antes** do `POST /nfse` e reutilizados intactos até o desfecho definitivo (`autorizado`, `recusado`, `divergente` ou `ja-guardado`).

| # | Cenário testado (`npm run test:nfse:idempotency`) | Mecanismo validado | Resultado |
|---|---|---|---|
| **1** | **Timeout antes da autorização** (SEFIN não recebeu) | `POST /nfse` expira → `GET /dps/{id42}` devolve `404` → reenvia **os mesmos bytes/nDPS** → autoriza 1 única NFS-e | **PASS** |
| **2** | **Perda de resposta após autorização** (nota nasceu na SEFIN) | `POST /nfse` cai pós-processamento → `GET /dps/{id42}` devolve chave + `GET /nfse/{chave}` confirma `DigestValue` → conclui sem 2º `POST` | **PASS** |
| **3** | **Recuperação após reiniciar o processo** (crash do Processo A) | Processo A grava bytes em disco (`FileTransmissaoStore`) e termina `pendente`; Processo B (com assinador bloqueado por spy) roda `retomarPendentes` e conclui com o mesmo `nDPS` | **PASS** |
| **4** | **Tentativas concorrentes e perda de trava (fencing)** | 2º worker simultâneo falha imediatamente com `ErroTransmissaoEmAndamento`; worker lento que perde o lease vencido falha com `ErroTravaPerdida` antes de `aoDecidir` | **PASS** |
| **5** | **Reenvio da mesma obrigação fiscal** | Cobriu 3 subcasos: `ja-guardado` na retomada; `E0014` com mesmos bytes (`DigestValue` idêntico) recuperada sem erro; `E0014` com valor diferente sinalizada como `divergente` | **PASS** |
| **6** | **Indisponibilidade temporária do governo (`HTTP 503`)** | Mantém `pendente` (`sem-resposta`) preservando bytes/nDPS gravados e conclui via `retomar()` quando serviço retorna, sem duplicidade | **PASS** |
| **7** | **Falha durante substituição (`e105102`) ou cancelamento (`e101101`)** | Recupera substituição pós-queda (`e105102`); **não** confunde nota substituída (`E0840` + `105102`) com cancelada; recupera cancelamento `101101` pós-queda e mantém idempotência no reenvio (`E0840`) | **PASS** |

---

#### 5.1.4 Validação dos Documentos Fiscais (XML, PDF/DANFSe, Chave e Eventos) e Limitações

Validado automaticamente pelo script `npm run validate:poc1` (`experiments/fiscal-poc/src/nfse-20261124/validate-poc1-artifacts.ts`) sobre os artefatos `--sim` (`20260727`) e os artefatos `--live` da Ladybug Labs (`20261124`):

1. **Consistência entre XML, PDF, chave e eventos:**
   - **Nota #1 (live):** chave válida (`ambGer=2`, mesmo `cMun` e CNPJ emitente), evento `e101101` registrado e consultado (`1` evento).
   - **Nota #2 (live, autorizada → substituída):** `conferirAssinatura` da `<infDPS>` = **`true`** tanto no XML avulso (`poc1-ladybug-dps-live.xml`) quanto no `<DPS>` embutido na NFS-e autorizada (`poc1-ladybug-nfse-autorizada-live.xml`), com **`DigestValue` idêntico**; PDF DANFSe v2 regenerado localmente é **determinístico byte a byte** (`Buffer.compare === 0`), exibe `DANFSe v2.0`, tarja vermelha `NFS-e SEM VALIDADE JURÍDICA`, chave de 50 dígitos, valor `R$ 1,00`, `Simples Nacional: 6,00%` e QR Code ≥ `15,2 mm` apontando para `ConsultaPublica/?tpc=1&chave=...`.
   - **Nota #3 (live, substituta → cancelada):** `<chSubstda>` dentro do XML da nota #3 aponta exatamente para a chave da nota #2; evento `e105102` confirmado na nota #2 (`1` evento); evento `e101101` confirmado na nota #3 (`1` evento); DANFSe PDF cancelado exibe marca d'água **`CANCELADA`** e a referência **`NFS-e Subst.: <chave_nota_2>`**.

2. **Limitações registradas da geração local de PDF (`@sinete/da@0.4.0`) e validação XMLDSig (`@sinete/core@0.3.0`):**

| Limitação observada | Evidência técnica medida | Impacto na Etapa 0 vs Etapa 1+ |
|---|---|---|
| **Leitor do `@sinete/da@0.4.0` desatualizado para `20261124`** | `readNfse` usa mapeamento `nfse/1.01-20260727` (`d.ibscbs?.finNFSe` e `d.ibscbs?.indDest`). No XML `20261124`, como esses campos foram movidos para `<infDPS>`, o PDF da nota #2 exibe `FINALIDADE: -` e o aviso incorreto `"DESTINATÁRIO DA OPERAÇÃO NÃO IDENTIFICADO NA NFS-e"` (contrastado com `--sim` `20260727`, onde exibe corretamente `NFS-e regular` e `O DESTINATÁRIO É O PRÓPRIO TOMADOR...`). Também não lê ajustes de `<IBSCBS>` `20261124`. | Aceitável na Etapa 0 para conferência técnica; **obrigatório corrigir** leitor/template antes de emitir DANFSe ao consumidor final na Etapa 1+. |
| **Código `cStat="101"` sem descrição textual na substituta** | `OPCOES_DANFSE.cStat` em `@sinete/da@0.4.0` não mapeia `"101"`, imprimindo literal `"101"` no DANFSe da nota #3 (em vez de descrição de NFS-e de substituição). | Cosmético na Etapa 0; mapear na Etapa 1+ junto do ajuste `20261124`. |
| **Truncamento de texto no PDF (`cortados: 1`)** | Texto do regime `"Optante - Microempresa ou Empresa de Pequeno Porte (ME/EPP)"` é truncado para `"Optante - Microempresa ou Empresa de P..."` (`doc.estatisticas.cortados === 1`). | Ajustar quebra/largura de coluna no layout DANFSe na Etapa 1+. |
| **Tipografia padrão PDF (não Arial / não PDF/A)** | `@sinete/da@0.4.0` usa fonte padrão PDF `Helvetica` (WinAnsi CP1252) em vez de Arial (NT 008/2026) ou PDF/A de arquivamento. | Adequado para prova técnica/impressão comum; avaliar embed de fonte se exigido em auditoria futura. |
| **CEP de 7 dígitos no `<emit>` devolvido pela SEFIN** | A base RFB/SEFIN devolveu `<emit><enderNac><CEP>` com 7 dígitos (zero inicial suprimido). `@sinete/da` aplica zero-padding visual (`06.715-400`), mas uma revalidação XSD estrita contra `TSCEP` (`[0-9]{8}`) falharia no XML retornado pela SEFIN se aplicada sem normalização. | Não revalidar XSD estrito no XML de retorno `<NFSe>` sem sanitização de `<emit>`; validar XSD estrito apenas na DPS de saída. |
| **Assinatura `<infNFSe>` da SEFIN não verificada por `@sinete/core@0.3.0`** | `conferirAssinatura(nfseXml, { elemento: 'infNFSe' })` retorna `algoritmo-nao-suportado` (`http://www.w3.org/2001/10/xml-exc-c14n#WithComments`). A assinatura da nossa `<infDPS>` (inclusive embutida) valida como `true`. | Suportar `xml-exc-c14n#WithComments` na Etapa 1+ caso seja necessário verificar criptograficamente a assinatura do servidor SEFIN localmente. |

---

#### 5.1.5 Inventário Exato de Versões, Endpoints, Schemas e Adaptações Locais

| Categoria | Item | Versão / Valor exato utilizado |
|---|---|---|
| **Runtime** | Node.js local (estação macOS) | `v24.3.0` |
| **Runtime** | Node.js Railway `staging` | `v22.23.5` (`Railpack 0.44.0`) |
| **Runtime** | Matriz multi-Node validada no harness | `v20.19.5`, `v22.17.0`, `v24.3.0` |
| **Dependência principal** | `sinete` (Apache-2.0, ESM puro, 0 binários nativos) | `0.8.0` |
| **Subpacotes `@sinete/*` (14)** | `@sinete/cert`, `@sinete/cli`, `@sinete/core`, `@sinete/da`, `@sinete/emissor`, `@sinete/ibs-cbs`, `@sinete/ibs-cbs-dados`, `@sinete/mdfe`, `@sinete/nfe`, `@sinete/nfse`, `@sinete/rejeicoes`, `@sinete/schemas`, `@sinete/transport`, `@sinete/validators` | `@sinete/cert@0.2.2`, `@sinete/cli@0.2.3`, `@sinete/core@0.3.0`, `@sinete/da@0.4.0`, `@sinete/emissor@0.3.5`, `@sinete/ibs-cbs@0.2.2`, `@sinete/ibs-cbs-dados@2026.9.3`, `@sinete/mdfe@0.6.0`, `@sinete/nfe@0.6.1`, `@sinete/nfse@0.4.1`, `@sinete/rejeicoes@0.4.1`, `@sinete/schemas@0.3.0`, `@sinete/transport@0.4.0`, `@sinete/validators@0.3.0` |
| **Deps externas de prod (2)** | `fflate`, `node-forge` | `fflate@0.8.3` (MIT), `node-forge@1.4.4` (BSD-3/GPL-2) |
| **DevDependencies do harness** | `@sinete/sefaz-sim`, `tsx`, `typescript`, `@types/node` | `@sinete/sefaz-sim@0.4.1`, `tsx@4.23.15`, `typescript@5.9.3`, `@types/node@22.20.7` |
| **Endpoints NFS-e (Prod. Restrita)** | SEFIN Nacional (`tpAmb=2`) | `https://sefin.producaorestrita.nfse.gov.br/API/SefinNacional` (servidor observado `SefinNacional_1.6.0`; TLS 1.2 renegociação mTLS; raiz `GlobalSign Root R46`) |
| **Endpoints NFS-e (Prod. Restrita)** | ADN Parâmetros Municipais | `https://adn.producaorestrita.nfse.gov.br` (endpoints Sinete `2026.09.26` / TLS `2026.09.25`) |
| **Endpoints SEFAZ-SP (Homolog.)** | NFC-e 65 / NF-e 55 (prontos para PoCs 2 e 3) | `https://homologacao.nfce.fazenda.sp.gov.br/ws/NFeAutorizacao4.asmx` / `https://homologacao.nfe.fazenda.sp.gov.br/ws/nfeautorizacao4.asmx` (ICP-Brasil v10) |
| **Schemas XSD** | Pacote Produção Restrita `24/11/2026` (`nfse/1.01-20261124`) | `esquemas-xsd-producao-restrita-20261124.zip` (SHA-256 `1ca83c1a...02c0`) → `src/nfse-20261124/schema-1.01-20261124.ts` |
| **Schemas XSD (Sinete)** | `@sinete/schemas@0.3.0` | `nfse/1.01-20260209`, `nfse/1.01-20260727`, `nfe/PL_010e`, `nfe/PL_010f` (sem `PL_010h`) |
| **Adaptações locais (harness)** | Todos isolados em `experiments/fiscal-poc/src/` | `guards.ts` (allowlist + `<tpAmb>1</tpAmb>`), `nfse-20261124/schema-1.01-20261124.ts`, `build-dps-20261124.ts` (norm. `TSDec2V2`), `nfse-adapter.ts` (`GET /dps/{id42}` + perfil idempotente + recuperação `e101101`/`e105102`), `poc1-ladybug-interactive.ts`, `poc1-cancelar-nota.ts` |

---

#### 5.1.6 Auditoria de Segurança, Privacidade e Isolamento de Ambientes

Auditoria executada sobre os **24 arquivos** gerados em `experiments/fiscal-poc/out/` (`npm run validate:poc1` + inspeção de tags e `.gitignore`):
- **Segredos persistidos:** **ZERO**. Confirmada ausência absoluta de `.pfx`, `.p12`, `.pem`, `.key`, senhas, blocos `PRIVATE KEY`, `POC_PFX_PASSWORD` ou `POC_CSC_TOKEN` em `out/` e em todo o repositório versionado. Nos XMLs assinados consta apenas a chave pública X.509 (`<X509Certificate>`), exigida pelo padrão XMLDSig.
- **Exposição de dados pessoais e fiscais nos artefatos locais:**
  - Os artefatos `--live` da Ladybug (`poc1-ladybug-*.xml`, `poc1-ladybug-*.pdf` e `*-report.json`) contêm dados cadastrais fiscais do emitente preenchidos no `<emit>` pela SEFIN/RFB (CNPJ, IM, razão social, endereço, CEP, telefone e e-mail corporativos da RFB), chaves de acesso e `nNFSe`. O tomador usado na DPS foi sintético (`CPF 111.444.777-35` — *"Tomador Teste Producao Restrita"*).
  - **Controle de versão:** `experiments/fiscal-poc/.gitignore` bloqueia integralmente `out/`, `*.pfx`, `*.p12`, `*.pem`, `*.key`, `node_modules/` (validado via `git status --ignored -s experiments/`). Nenhum XML/PDF identificável ou certificado será versionado; os dados neste relatório são sanitizados.
- **Isolamento Produção Restrita vs Produção:** preservado em 3 camadas independentes — `guards.ts` (allowlist estrita + bloqueio de `<tpAmb>1</tpAmb>` inclusive dentro de payloads GZip+Base64 + recusa de PFX dentro do repo), `build-dps-20261124.ts` (`ambiente` restrito a `'homologacao'`) e `nfse-adapter.ts` (`criarEmissorNfseAdaptado` rejeita `ambiente !== 'homologacao'`).

---

### 5.2 PoC 2 — NFC-e modelo 65 SEFAZ-SP Homologação (`npm run poc:2:nfce:live`)

- **Pré-requisitos:**
  - [ ] CNPJ paulista (`UF=SP`) contribuinte de ICMS com **IE ativa**.
  - [ ] Certificado **e-CNPJ A1** válido do estabelecimento (fora do Git).
  - [ ] Estabelecimento credenciado em **Homologação** no Portal NFC-e SP (`https://nfce.fazenda.sp.gov.br`).
  - [ ] **CSC de Homologação** (`POC_CSC_ID` + `POC_CSC_TOKEN`, 16–36 chars) para QR Code v2 (ou `POC_QR_VERSION=3` se validar QR v3 sem CSC em homologação SP). **Nunca usar CSC de Produção.**
  - [ ] Variáveis obrigatórias: `POC_PFX_PATH`, `POC_CNPJ`, `POC_IE`, `POC_CMUN`, `POC_CSC_ID`, `POC_CSC_TOKEN` (+ senha via arquivo chmod 600 ou prompt oculto).

### 5.3 PoC 3 — NF-e modelo 55 + Devolução `finNFe=4` SEFAZ-SP Homologação (`npm run poc:3:nfe:live`)

- **NÃO exige** CSC de NFC-e.
- **Pré-requisitos:**
  - [ ] Mesmo CNPJ paulista contribuinte de ICMS com **IE ativa** e e-CNPJ A1 válido (fora do Git).
  - [ ] Credenciamento em Homologação NF-e SP confirmado (geralmente de ofício conforme Portaria SRE 80/2025).
  - [ ] **Chave de acesso de uma NFC-e autorizada em homologação na PoC 2** (lida automaticamente de `out/poc2-result-live.json` ou informada via `POC_NFCE_REF_CHAVE`).
  - [ ] Variáveis obrigatórias: `POC_PFX_PATH`, `POC_CNPJ`, `POC_IE`, `POC_CMUN` (+ senha via arquivo chmod 600 ou prompt oculto).

---

## 6. Revisão Crítica dos Códigos Tributários Usados nas Simulações (Item 7)

> **Regra de ouro:** aprovação no simulador (`@sinete/sefaz-sim`) comprova **exclusivamente** aderência de schema XSD, assinatura XMLDSig, cálculo aritmético e protocolo de comunicação. **NÃO equivale, em nenhuma hipótese, a validação contábil ou enquadramento tributário correto.**

| Campo / Cenário | Valor usado na simulação (`--sim`) | Revisão técnica/regulatória SP (nov–dez/2026) | Status contábil |
|---|---|---|---|
| **NFS-e `cTribNac`** | `050801` | Refere-se a LC 116 item **05.08** (guarda, tratamento, embelezamento/banho e tosa). Para consultas/cirurgias veterinárias o enquadramento típico é **05.01** (`050101`) ou **05.02** (`050201`, hospitais/clínicas veterinárias). Para teste com Ladybug Labs usar item `01.xx` (software/TI) compatível com CNAE/IM. Necessário confirmar também desdobramento municipal (`cTribMun`) e **NBS 2.0** (9 dígitos). | **Placeholder técnico — pendente contador** |
| **NF-e/NFC-e `NCM`** | `23091000` (ração pet) | NCM oficial vigente (`Alimentos para cães ou gatos, acondicionados para venda a retalho`). **Atenção SP:** pela **Portaria SRE nº 20/2026** (vigente desde **01/08/2026**), a SEFAZ-SP revogou o Anexo XII da Portaria CAT 68/2019 e **excluiu rações pet (`2309.10.00`) do ICMS-ST em SP**. Contudo, outros produtos comuns em pet shops (medicamentos veterinários, antipulgas, produtos de higiene/limpeza) podem permanecer sujeitos a ICMS-ST ou benefícios fiscais específicos. | **Placeholder técnico — pendente contador** |
| **NF-e/NFC-e `CEST`** | Omitido na simulação | Ração pet possui `CEST 22.001.00` no Convênio ICMS 142/2018. Confirmar com o contador se, após a exclusão da ST em SP pela Portaria SRE 20/2026, o `CEST` deve ser omitido ou mantido por conta da Cláusula 20ª do Convênio ICMS 142/2018. | **Pendente contador** |
| **NF-e/NFC-e `CFOP` + `CSOSN` (venda)** | `CFOP 5102` + `CSOSN 102` | Coerente para revenda interna em SP no Simples Nacional de mercadoria **sem** ICMS-ST (caso da ração após 01/08/2026). Para SKUs **com** ICMS-ST já retido anteriormente, o correto em SP no Simples é **`CFOP 5405` + `CSOSN 500`**. Para venda interestadual ou para contribuinte com crédito (`CSOSN 101`), regras mudam totalmente. | **Placeholder técnico — pendente contador** |
| **PIS/COFINS no Simples (`CRT=1`)** | `CST 49` (`vBC=0`, `aliquota=0`) | Amplamente usado em Simples Nacional para produtos não monofásicos; porém pet shops vendem itens sujeitos a **PIS/COFINS monofásico ou alíquota zero** (ex.: alguns itens de higiene/perfumaria/medicamentos veterinários -> `CST 04` / `06`) que impactam diretamente o cálculo do PGDAS-D! | **Placeholder técnico — pendente contador** |
| **Devolução `finNFe=4` (PoC 3)** | `tpNF=0`, `CFOP 1202`, `CSOSN 900`, `indPres=1`, sem `<IBSCBS>` | **Pontos obrigatórios para o contador:** (a) confirmar **`CFOP 1202`** (mercadoria sem ST) vs **`CFOP 1411`** (mercadoria com ST); (b) confirmar **`CSOSN 900`** vs **`CSOSN 102`/`500`** na entrada de devolução de consumidor final (CPF não contribuinte); (c) confirmar se `indPres` deve ser `1` ou `0`; (d) confirmar obrigatoriedade de destacar `<IBSCBS>` na devolução (`finNFe=4`) em 2027 (NT 2025.002-RTC). | **Placeholder técnico — pendente contador** |
| **IBS/CBS (`cIndOp`, `CST`, `cClassTrib`)** | `cIndOp=100301`, `CST=000`, `cClassTrib=000001` | Valores genéricos de tributação integral usados apenas para validar presença da tag `<IBSCBS>` no XSD. A LC 214/2025 prevê tratamentos específicos (ex.: reduções setoriais ou enquadramento próprio do Simples Nacional via NT 2026.005 `tpRegimeIBSCBS`/`cAtivSN`). **Nunca usar em produção sem tabela validada pela contabilidade.** | **Placeholder técnico — pendente contador** |

---

## 7. Medições Reais de Reaproveitamento e Storage (Etapa 0)

- **Reaproveitamento efetivo entre PoC 2 (NFC-e 65) e PoC 3 (NF-e 55):** ~85% da stack técnica compartilhada (`sinete/nfe`, `sinete/cert`, `sinete/transport`, `resolverEnvioSemResposta`, `110111`, inutilização).
- **Pegada real de armazenamento (XML + PDF por documento):** NFS-e `~19 KB` (`6,8 KB` XML + `12,3 KB` DANFSe v2 PDF); NFC-e `~12 KB` (`5,9 KB` XML + `6,1 KB` DANFC-e PDF); NF-e `~11 KB` (`5,9 KB` XML + `5,4 KB` DANFE A4 PDF) → `~1,5 GB` para 100.000 documentos em retenção legal de 6 anos.

---

## 8. Lições Aprendidas para a Futura Arquitetura Fiscal do PetMi Hub + Matriz Gate 0

### 8.1 Lições arquiteturais consolidadas para o futuro `packages/fiscal-engine` (Etapa 1+)

> **Sem implementação definitiva nesta fase:** estas diretrizes registram aprendizados comprovados na Etapa 0 para orientar o desenho futuro, mantendo o módulo Financeiro e o código de produção intocados até a aprovação do Gate 0.

1. **Outbox fiscal com persistência pré-envio e trava com fencing (`TransmissaoStore` sobre PostgreSQL):** gravar o XML já assinado e o identificador fiscal (`nDPS` / `nNF`) antes de qualquer chamada HTTP/SOAP e adquirir trava exclusiva com token de fencing antes de transmitir ou concluir; em qualquer estado `UNKNOWN`, **jamais** gerar nova identidade fiscal automaticamente.
2. **Normalização de contrato REST `GET /dps/{id}` (`45 ↔ 42`) e aderência de schema por vigência:** manter a tradução canônica `idDps45 → idConsulta42` (sem `"DPS"`) na camada do cliente NFS-e até o patch upstream em `@sinete/nfse` e `@sinete/sefaz-sim`, e manter mecanismo de tabela de vigência por ambiente/data (`1.01-20260209`, `1.01-20260727`, `1.01-20261124`, `PL_010h`) regenerada via `tools/xsd-codegen`.
3. **Validação lexical estrita e pré-normalização antes da assinatura:** normalizar valores/alíquotas (`TSDec2V2`, `TSDec1V2`, `TSDec15V2`), validar tamanho/formato numérico de `nDPS`/`serie` e executar `validarRaiz` contra o XSD vigente antes de assinar — evitando desperdício de numeração fiscal.
4. **Sincronização cadastral do emissor via ADN antes de habilitar o tenant:** conferir `cLocEmi` contra o município do CNPJ na RFB (evitando `E0041`) e consultar `/parametrizacao/{cMun}/convenio` + `/aliquota` no onboarding fiscal.
5. **Pacote ESM isolado (`moduleResolution: NodeNext`) alinhado ao runtime Node 22 LTS do Railway:** o `backend/tsconfig.json` atual (`module: commonjs`, `moduleResolution: node`) não resolve subpath exports da `sinete`; o motor fiscal futuro deve nascer em pacote ESM dedicado (consumível no Node `22.23.5` do Railway staging via `require(esm)` ou interface assíncrona de worker).
6. **Máquina de estados estrita para eventos (`101101` × `105102` × `E0840`):** distinguir explicitamente nota cancelada (`101101`) de nota substituída (`105102`) ao tratar rejeições `E0840` ou recuperar quedas pós-envio de evento.
7. **Correção de DANFSe local para schema `20261124` antes da entrega a clientes:** atualizar leitor/template (`finNFSe`/`indDest` em `<infDPS>`, descrição `cStat="101"`, quebra de texto sem truncamento e tipografia) antes de liberar PDF ao tutor/cliente final.
8. **Separação estrita entre motor técnico e parametrização contábil + custódia segura:** enquadramentos tributários (`cTribNac`, `cTribMun`, NCM, CEST, CFOP, CSOSN, PIS/COFINS, IBS/CBS) devem ser dados versionados validados por contador; XMLs/PDFs reais (que carregam dados cadastrais de `<emit>` da RFB) devem residir exclusivamente em storage privado criptografado (retenção mínima 6 anos), enquanto certificados A1 operam 100% em memória via cofre cifrado.

### 8.2 Matriz de Capacidades Comprovadas, Limitações e Riscos Restantes

| Domínio | Capacidade comprovada | Evidência (`--live` vs `--sim`) | Limitações / Riscos restantes |
|---|---|---|---|
| **Infraestrutura NFS-e Nacional (SEFIN + ADN)** | Convênio + alíquota ADN, montagem/assinatura DPS `20261124`, emissão síncrona, consulta XML, recuperação `UNKNOWN` via `GET /dps/{id42}`, substituição `e105102`, cancelamento `e101101`, consulta de eventos | **`PASS --live`** (Produção Restrita, 03/12/2026, 0 notas ativas ao final) | Validação mTLS executada em macOS (`Node v24.3.0`); handshake mTLS em container Linux/Railpack (`Node 22.23.5`) ainda não rodado em Docker local. |
| **Contrato `GET /dps/{id}` e Resiliência Distribuída** | Normalização 45↔42, adapter isolado, trava com fencing, `FileTransmissaoStore`, `retomarPendentes`, 7 cenários distribuídos (timeout antes/depois, restart, concorrência, `E0014` idêntica/divergente, `HTTP 503`, falhas em `105102`/`101101`) | `GET /dps/{id42}`, `e105102` e `e101101` **`PASS --live`**; 7 cenários **`PASS --sim`** (`test:nfse:adapter`, `test:nfse:idempotency`) | Bug upstream aberto em `@sinete/nfse@0.4.1` (envia prefixo `DPS`) e `@sinete/sefaz-sim@0.4.1` (indexa 45 chars); necessário patch upstream ou fork interno na Etapa 1. |
| **Documentos Fiscais NFS-e (XML + DANFSe v2)** | XMLDSig `<infDPS>` válida (`true`), `DigestValue` idêntico na DPS avulsa e embutida, PDF determinístico byte a byte, QR Code ≥ 15,2 mm, marca `CANCELADA` e `NFS-e Subst.` | **`PASS`** (`validate:poc1` em `--live` e `--sim`) | `@sinete/da@0.4.0` não lê `finNFSe`/`indDest` no leiaute `20261124` (`FINALIDADE: -` e aviso falso de destinatário não identificado), imprime `"101"` literal em substituta, trunca texto (`cortados: 1`), usa Helvetica e `@sinete/core@0.3.0` não verifica `xml-exc-c14n#WithComments` do `<infNFSe>`. |
| **NFC-e 65 e NF-e 55 + Devolução `finNFe=4` (SEFAZ-SP)** | Fluxos completos (contingência `tpEmis=9`, substituição `110112`, CC-e `110110`, cancelamento `110111`, inutilização, devolução `finNFe=4` com `<refNFe>`, DANFC-e 80mm e DANFE A4) | **`PASS --sim`**; **`BLOCKED --live`** | Dependem de Parceiro Fundador de SP (IE ativa, credenciamento homologação, CSC Homologação). `@sinete/schemas@0.3.0` ainda não inclui `PL_010h v1.03` (obrigatório até 01/03/2027 para NT 2026.005 Simples). |
| **Segurança, Isolamento e Conformidade Contábil** | 0 segredos persistidos, `out/` no `.gitignore`, allowlist estrita e bloqueio `<tpAmb>1</tpAmb>` testados | **`PASS`** (`test:guards`, `validate:poc1`) | Regras tributárias pet/vet (`cTribNac`, NCM, CEST, CFOP, CSOSN, IBS/CBS, consumo clínico, pacotes) permanecem **PENDENTES** de parecer contábil formal. |

### 8.3 Critérios Objetivos para Aprovação Definitiva da Etapa 0 (Gate 0)

O Gate 0 permanece **FECHADO (EM ABERTO)** e só poderá ser aprovado quando **todos** os critérios abaixo estiverem `PASS`:

1. **[FEITO — `PASS`] Etapa 0A e Segurança:** auditoria Sinete, isolamento contra produção (`guards.ts`), proteção de artefatos (`out/` fora do Git) e validação em matriz Node compatível com Railway (`22.x`).
2. **[FEITO — `PASS`] PoC 1 `--live` (NFS-e Nacional Produção Restrita):** emissão, consulta, recuperação de `UNKNOWN` via `GET /dps/{id42}`, DANFSe v2, substituição `e105102`, cancelamento `e101101`, compatibilidade `nfse/1.01-20261124` e suíte de idempotência/regressão aprovadas.
3. **[PENDENTE — `BLOCKED`] PoC 2 `--live` (NFC-e 65 SEFAZ-SP Homologação):** executada com Parceiro Fundador SP (autorização síncrona, QR Code lido apontando para homologação SP, `NFeConsultaProtocolo4`, contingência `tpEmis=9` + `110112`, `110111`, inutilização e DANFC-e 80mm).
4. **[PENDENTE — `BLOCKED`] PoC 3 `--live` (NF-e 55 SEFAZ-SP Homologação):** executada com Parceiro Fundador SP (NF-e normal, devolução `finNFe=4` referenciando a NFC-e da PoC 2, CC-e `110110`, cancelamento `110111`, inutilização e DANFE A4).
5. **[PENDENTE] Parecer Contábil Formal:** respostas assinadas do Questionário da Parte 4 de [`HUB_FISCAL_ETAPA0_PLAYBOOK_E_GOVERNANCA.md`](HUB_FISCAL_ETAPA0_PLAYBOOK_E_GOVERNANCA.md) cobrindo serviços veterinários/pet, produtos SP (Portaria SRE 20/2026), consumo clínico, fato gerador de pacotes/reservas, devoluções `finNFe=4` e IBS/CBS 2027.
6. **[PENDENTE] Validação mTLS Linux/OpenSSL 3 (complemento de infra):** smoke de handshake mTLS contra SEFIN/SEFAZ-SP homologação a partir de imagem Linux equivalente ao Railpack (`Node 22.23.5`) antes da Etapa 1.

> **Nota DP-FISCAL-001 / DA-01 — homologação técnica ≠ disponibilidade comercial:** os critérios acima são de **homologação técnica de PoC (Gate 0)** e permanecem integralmente obrigatórios, incluindo a PoC 3 (`DA-01` travada). Os `PASS` de PoC (em especial o da PoC 1 hoje e o futuro da PoC 3) **não** equivalem a prontidão ou disponibilidade comercial: para o lançamento comercial V1 (`GL1`) faltam parametrização tributária validada pelo contador, DANFSe/DANFC-e corrigidos, integração com comanda/Caixa/Financeiro/Estoque sem duplicidade, rateio determinístico de pagamentos, onboarding obrigatório por emitente (`RL-O`), painel e Conciliação, validação em 3 níveis de documentos externos, contingência operada, `PL_010h`/IBS-CBS antes de `01/03/2027`, revisão de segurança e piloto em produção (ver §6 e §10 de [`HUB_FISCAL_V1_ROADMAP_E_DECISAO_PRODUTO.md`](HUB_FISCAL_V1_ROADMAP_E_DECISAO_PRODUTO.md)). A NF-e 55 só entra em disponibilidade comercial no `GL2` (Fiscal V2).

---

## 9. Documentos e Comandos Relacionados na Etapa 0

- **Decisão de produto aprovada, roadmap, estratégia de pagamentos/rateio, validação externa, onboarding por emitente e indicadores NF-e (DP-FISCAL-001):** [`docs/architecture/HUB_FISCAL_V1_ROADMAP_E_DECISAO_PRODUTO.md`](HUB_FISCAL_V1_ROADMAP_E_DECISAO_PRODUTO.md)
- **Auditoria somente leitura do Hub atual (gaps P0/P1/P2 e invariantes financeiras):** [`docs/architecture/HUB_FISCAL_AUDITORIA_HUB_ATUAL.md`](HUB_FISCAL_AUDITORIA_HUB_ATUAL.md)
- **Guia de credenciamento SP, procedimento seguro de certificados, governança, questionário contábil e checklist PoCs 2/3:** [`docs/architecture/HUB_FISCAL_ETAPA0_PLAYBOOK_E_GOVERNANCA.md`](HUB_FISCAL_ETAPA0_PLAYBOOK_E_GOVERNANCA.md)
- **Harness isolado (fora dos workspaces de produção):** `experiments/fiscal-poc/`
- **Bateria técnica de verificação local (0 emissão real):** `cd experiments/fiscal-poc && npm run typecheck && npm run test:guards && npm run test:schema:20261124 && npm run test:nfse:adapter && npm run test:nfse:idempotency && npm run audit:sinete && npm run poc:all:sim && npm run validate:poc1`
