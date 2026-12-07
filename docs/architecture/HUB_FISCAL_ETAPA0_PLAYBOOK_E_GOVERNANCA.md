# PetMi Hub Fiscal (SP-First) — Playbook Etapa 0, Rascunho de Governança e Questionário Contábil

> **STATUS: RASCUNHO OPERACIONAL E DE GOVERNANÇA — ETAPA 0 (GATE 0 FECHADO / EM ABERTO).**
> - **PoC 1 Governamental (NFS-e Nacional Produção Restrita):** **`PASS`** (03/12/2026 — infraestrutura técnica validada com e-CNPJ A1 Ladybug Labs, incluindo `GET /dps/{id42}`, DANFSe v2, substituição `e105102` e cancelamento `e101101`, com 0 notas ativas ao final).
> - **Marco Hub UI (05/12/2026):** primeira NFS-e governamental emitida pela UI do PetMi Hub — **`PASS`** (autorização, persistência, reinício, UNKNOWN, downloads, cancelamento; A1 efêmero; vault=0). **Não** altera os critérios do Gate 0 abaixo. Detalhes: [`HUB_FISCAL_POC_ETAPA0_REPORT.md`](HUB_FISCAL_POC_ETAPA0_REPORT.md) §5.1.1-B.
> - **PoCs 2 e 3 Governamentais (SEFAZ-SP Homologação):** **`BLOCKED`** (aguardando Parceiro Fundador de SP — usar o checklist da Parte 5).
> - **Validação Contábil:** **`PENDENTE`** (questionário da Parte 4).
> - **Decisão de Produto DP-FISCAL-001 (APROVADA em 03/12/2026):** o **Fiscal V1** será lançado com **NFS-e Nacional + NFC-e 65 em conjunto**; a **NF-e 55** fica para a segunda entrega comercial (V2) e **DA-01 foi travada mantendo a PoC 3 como critério obrigatório do Gate 0** (homologação técnica ≠ disponibilidade comercial). Detalhes, estratégia determinística de pagamentos/rateio, validação de documentos externos, onboarding por emitente e auditoria do Hub atual em [`HUB_FISCAL_V1_ROADMAP_E_DECISAO_PRODUTO.md`](HUB_FISCAL_V1_ROADMAP_E_DECISAO_PRODUTO.md) e [`HUB_FISCAL_AUDITORIA_HUB_ATUAL.md`](HUB_FISCAL_AUDITORIA_HUB_ATUAL.md).
>
> Este documento **não** substitui o `ADR_HUB_FISCAL.md` final nem altera `PRODUCT_BOUNDARIES.md` ou `HUB_FINANCIAL_MODEL.md`, e **não** autoriza alterações em produção ou no Financeiro enquanto o Gate 0 permanecer fechado.

---

## Parte 1 — Guia Simples de Credenciamento em Homologação (Parceiros Fundadores de SP)

Este guia pode ser compartilhado diretamente com o dono da clínica/pet shop (ou seu contador) em São Paulo para habilitar o ambiente de **testes (Homologação)** sem nenhum efeito fiscal real.

### O que é preciso ter antes de começar
- Empresa sediada no **Estado de São Paulo** com **Inscrição Estadual (IE) ativa** (para venda de produtos/ração/acessórios).
- **Certificado Digital e-CNPJ modelo A1** válido (arquivo `.pfx` ou `.p12`) — instalado no navegador apenas para acessar o portal da SEFAZ-SP, ou utilizado pelo contador com procuração estadual.
- Regime preferencial no piloto: **Simples Nacional (ME/EPP)**.

### Passo 1 — Confirmar credenciamento de NF-e (modelo 55) em Homologação SP
1. Em São Paulo, contribuintes com IE ativa costumam ser credenciados de ofício para NF-e (`Portaria SRE 80/2025`), inclusive em homologação.
2. Para confirmar (ou solicitar caso não conste): acessar o **Portal da NF-e SP** (`https://portal.fazenda.sp.gov.br/servicos/nfe` → *Credenciamento*) com o e-CNPJ ou usuário do Posto Fiscal Eletrônico (PFE) e verificar se o CNPJ aparece como **Credenciado em Homologação (Ambiente de Testes)**.

### Passo 2 — Credenciar NFC-e (modelo 65) em Homologação SP
1. Acessar o **Portal NFC-e da SEFAZ-SP**: `https://nfce.fazenda.sp.gov.br`.
2. Fazer login na área restrita com o **e-CNPJ A1** (ou conta do contabilista vinculado).
3. No menu **Credenciamento**, selecionar a opção para credenciar o estabelecimento no **Ambiente de Testes (Homologação)** (não é obrigatório ativar Produção neste momento).
4. Confirmar os dados cadastrais (CNPJ, IE e endereço) e concluir o credenciamento.

### Passo 3 — Gerar o CSC de Homologação (Código de Segurança do Contribuinte)
1. Ainda logado no **Portal NFC-e SP**, abrir o menu **Gerenciar CSC → Ambiente de Testes (Homologação)**.
2. **Atenção crítica:** confira no topo da tela que o ambiente selecionado é **TESTES / HOMOLOGAÇÃO** — **nunca** gerar nem compartilhar o CSC de Produção nesta etapa.
3. Clicar em **Gerar Novo CSC**.
4. Anotar os dois valores gerados pela SEFAZ-SP:
   - **ID do Token (idCSC):** 6 dígitos (ex.: `000001`).
   - **Código CSC:** sequência alfanumérica (16 a 36 caracteres).

### Passo 4 — (Opcional, para NFS-e de serviços) Confirmar cadastro na Produção Restrita da NFS-e Nacional
1. Acessar o portal de **Produção Restrita** da NFS-e Nacional (`https://www.producaorestrita.nfse.gov.br/EmissorNacional`) usando o **e-CNPJ A1**.
2. Realizar o primeiro acesso / configuração de cadastro do prestador no ambiente de testes (verificando Inscrição Municipal e regime do Simples Nacional).

### Dados que o Parceiro / Contador precisa confirmar para a sessão de testes
- CNPJ, Razão Social, Inscrição Estadual (IE), Inscrição Municipal (IM, se aplicável), Código IBGE do município (ex.: `3550308` para São Paulo) e CEP.
- **ID + Token do CSC de Homologação** (nunca o de produção).
- **Não enviar o arquivo `.pfx` nem a senha por WhatsApp, e-mail ou chat** — seguir o procedimento da Parte 2 abaixo.

---

## Parte 2 — Procedimento Seguro para Uso de Certificados A1 e Credenciais de Parceiros

### Regras invioláveis (proibições absolutas)
- **NUNCA** salvar `.pfx`, `.p12`, `.pem`, `.key`, `.env` com segredos ou CSC dentro do repositório Git (o harness `experiments/fiscal-poc/src/env.ts` bloqueia automaticamente qualquer caminho dentro do repositório).
- **NUNCA** colar senhas, tokens CSC, conteúdo Base64 de certificados ou chaves privadas em conversas com IA, tickets, Slack, WhatsApp ou e-mails em texto claro.
- **NUNCA** digitar `export POC_PFX_PASSWORD=...` diretamente em shell com histórico ativo (`~/.zsh_history`) nem em terminal compartilhado em tela/gravação.
- **NUNCA** logar certificado, senha, chave privada ou CSC no stdout/stderr.
- **NUNCA** utilizar CSC de Produção nem apontar o harness para endpoints de produção (o harness bloqueia ambos em código via `guards.ts`).

### Fluxo operacional recomendado para executar uma PoC `--live`

#### Modalidade A (Preferencial — menor risco)
Execução **assistida em chamada com o responsável do certificado** ou em cofre temporário restrito na estação de quem possui autorização formal escrita do parceiro:
1. Criar diretório isolado **fora do repositório** com permissão exclusiva do usuário:
   ```bash
   mkdir -p ~/.local/petmi-fiscal-homolog
   chmod 700 ~/.local/petmi-fiscal-homolog
   ```
2. Copiar o `.pfx` para `~/.local/petmi-fiscal-homolog/parceiro.pfx` e aplicar `chmod 600 ~/.local/petmi-fiscal-homolog/parceiro.pfx`.
3. **Para a senha do certificado (sem histórico de shell):**
   - **Opção 1 (mais prática):** não passar `POC_PFX_PASSWORD`; ao rodar o script, o harness abre um **prompt mascarado (sem eco)** no terminal local.
   - **Opção 2 (múltiplas execuções na mesma sessão):** salvar a senha em um arquivo temporário protegido (`chmod 600 ~/.local/petmi-fiscal-homolog/pass.txt`) e passar `POC_PFX_PASSWORD_FILE=~/.local/petmi-fiscal-homolog/pass.txt`.
4. Executar somente a PoC desejada (exemplos):
   ```bash
   # PoC 1 isolada (NFS-e Nacional — NÃO exige IE nem CSC)
   cd experiments/fiscal-poc
   POC_PFX_PATH="$HOME/.local/petmi-fiscal-homolog/cert.pfx" \
   POC_CNPJ="00000000000100" \
   POC_CMUN="3550308" \
   POC_CTRIB_NAC="010501" \
   npm run poc:1:nfse:live

   # PoC 2 (NFC-e SP Homologação — exige IE + CSC de homologação)
   POC_PFX_PATH="$HOME/.local/petmi-fiscal-homolog/parceiro.pfx" \
   POC_CNPJ="00000000000100" \
   POC_IE="000000000000" \
   POC_CMUN="3550308" \
   POC_CSC_ID="000001" \
   POC_CSC_TOKEN="***CSC_HOMOLOGACAO***" \
   npm run poc:2:nfce:live

   # PoC 3 (NF-e 55 + Devolução finNFe=4 — NÃO exige CSC)
   POC_PFX_PATH="$HOME/.local/petmi-fiscal-homolog/parceiro.pfx" \
   POC_CNPJ="00000000000100" \
   POC_IE="000000000000" \
   POC_CMUN="3550308" \
   npm run poc:3:nfe:live
   ```
5. **Descarte seguro imediato ao encerrar a sessão de testes:**
   ```bash
   rm -rf ~/.local/petmi-fiscal-homolog
   ```
   - Revogar o CSC de homologação temporário no Portal NFC-e SP caso o parceiro prefira rotacioná-lo após o teste.
   - **Nunca versionar** os arquivos gerados em `experiments/fiscal-poc/out/` (bloqueados pelo `.gitignore`): XMLs e PDFs `--live` trazem dados cadastrais da RFB no bloco `<emit>` (CNPJ, razão social, endereço, CEP, telefone e e-mail) e não devem ser compartilhados sem sanitização prévia.
   - Antes de iniciar o assistente da PoC 1 em novas rodadas, informar sempre o código IBGE (`cMun`) correspondente ao cadastro RFB do CNPJ emissor (evita rejeição `E0041`) e duas casas decimais nos percentuais (`TSDec2V2`, ex.: `6.00`), já normalizados pelo harness.

---

## Parte 3 — Rascunho de Governança Fiscal SP-First (Pré-ADR)

> Este rascunho consolida as regras que irão compor o `ADR_HUB_FISCAL.md` final após aprovação do Gate 0.

### 3.1 Matriz de Elegibilidade do MVP (SP-First, Infraestrutura Própria)

| Perfil do Estabelecimento | NFS-e Nacional Direta | NFC-e (65) Direta SP | NF-e (55) Direta SP | Status no MVP |
|---|---|---|---|---|
| Clínica/Pet Shop SP — **Simples Nacional (ME/EPP)** | **Sim** (SEFIN Nacional + ADN) | **Sim** (SEFAZ-SP, com IE + CSC) | Tecnicamente **sim** (SEFAZ-SP, incl. devolução `finNFe=4`) — **PoC 3 preservada; entrega comercial na V2** | **Fiscal V1: NFS-e + NFC-e em conjunto.** NF-e 55 → 2ª entrega comercial (DP-FISCAL-001) |
| Prestador Pet SP — **MEI** | **Sim** (SEFIN Nacional + ADN) | Somente se contribuinte ICMS com IE + CSC | Somente se contribuinte ICMS com IE | **Dentro do escopo MVP (NFS-e)** |
| Veterinário **Autônomo PF (CPF)** em SP | Condicionado a cadastro prévio no **CNC** municipal + e-CPF A1 (ou procuração RFB validada) | Não se aplica | Não se aplica | **Condicionado à validação live + contábil** |
| **Lucro Presumido / Lucro Real** em município SP **não aderente** ao Emissor Nacional (ex.: capital SP / Nota do Milhão) | **NÃO suportado** (sem webservices municipais individuais) | Tecnicamente compatível em SP, mas sem NFS-e integrada | Tecnicamente compatível em SP, mas sem NFS-e integrada | **Fora do MVP** (futuro BYOP via `FiscalProviderRouter`) |
| Estabelecimentos **fora de SP** | NFS-e Simples é nacional, mas rollout controlado começa em SP | **Fora do MVP** (travado por `emitter.uf = 'SP'`) | **Fora do MVP** (travado por `emitter.uf = 'SP'`) | **Fora do MVP** (expansão futura SVRS / outras UFs) |

> **Nota DP-FISCAL-001:** a coluna "NF-e (55)" acima descreve **viabilidade técnica** (objeto da PoC 3), não escopo do primeiro lançamento comercial. No Fiscal V1, operações que exigiriam NF-e 55 (devolução fora do prazo da NFC-e, venda a PJ que exija NF-e, venda interestadual, transferências entre CNPJs) seguem os **procedimentos operacionais seguros** (POP-01 a POP-11) do documento de decisão.

### 3.2 Divisão de Responsabilidades (PetMi × Parceiro × Contador)

| Responsabilidade | PetMi (Ladybug Labs) | Estabelecimento Parceiro | Contador Parceiro |
|---|---|---|---|
| Infraestrutura de emissão, outbox ACID, fila, retry, `unknown` recovery, guarda XML/PDF 6 anos | **Responsável** | — | Acesso via exportação ZIP contábil |
| Atualização técnica de schemas/NTs (incl. `PL_010h`, `20261124`, NTs 2027) | **Responsável** | — | Avisa impacto tributário no cliente |
| Validade do certificado A1, credenciamento SEFAZ-SP/CNC e geração de CSC | Alertas automáticos (30/15/7/1 dias) e onboarding guiado | **Responsável** | Apoia no credenciamento |
| Enquadramento fiscal (NCM, CEST, CFOP, CSOSN, PIS/COFINS, LC 116, NBS, IBS/CBS) | Disponibiliza perfis versionados e travas de schema | Aprova e configura no Hub | **Responsável técnico-tributário** |
| Decisão de cancelamento/substituição/devolução após estorno financeiro | Sinaliza pendência em `Conciliação` (proibido auto-cancelar) | **Decide e aciona** no Hub | Orienta prazo (30 min NFC-e, denúncia espontânea SIPET, NF-e 55 devolução) |

### 3.3 Critérios Objetivos de Go / No-Go do Gate 0

O Gate 0 permanece **FECHADO (EM ABERTO)** e só pode ser marcado como **APROVADO (GO)** quando **todos** os critérios abaixo estiverem `PASS`:
1. **`[PASS — 01–03/12/2026]` Etapa 0A (Sinete + Adapter + Idempotência + Segurança):** auditoria `sinete@0.8.0` concluída (`PASS`), runtime compatível validado (`Node 20.19 / 22.17 / 24.3`, alinhado ao `22.23.5` do Railway staging), proteção contra produção (`guards.ts`) aprovada, schema `nfse/1.01-20261124` + adapter `GET /dps/{id42}` e 7 cenários de idempotência distribuída aprovados (`PASS`), além do plano definido para `PL_010h`.
2. **`[PASS — 03/12/2026]` PoC 1 `--live` (NFS-e Nacional Produção Restrita):** emissão autorizada, consulta `GET /nfse/{chave}`, recuperação de `UNKNOWN` via `GET /dps/{id}` de 42 posições (sem duplicidade), DANFSe v2 validado (com limitações de `@sinete/da@0.4.0` registradas), substituição `e105102`, cancelamento `e101101` e 0 notas de teste ativas ao final.
3. **`[PENDENTE — BLOCKED]` PoC 2 `--live` (NFC-e 65 SEFAZ-SP Homologação):** autorização síncrona, QR Code lido por leitor real apontando para SEFAZ-SP homologação, `NFeConsultaProtocolo4`, cancelamento `110111`, contingência `tpEmis=9` + substituição `110112` e inutilização aceitos pela SEFAZ-SP com Parceiro Fundador de SP.
4. **`[PENDENTE — BLOCKED]` PoC 3 `--live` (NF-e 55 SEFAZ-SP Homologação):** NF-e normal, **NF-e de devolução `finNFe=4` referenciando a NFC-e da PoC 2**, CC-e `110110`, cancelamento `110111`, inutilização e DANFE A4 aceitos pela SEFAZ-SP com Parceiro Fundador de SP.
5. **`[PENDENTE]` Validação contábil:** respostas assinadas/formalizadas para o questionário da Parte 4 abaixo.
6. **`[PENDENTE]` Complemento mTLS em container Linux/OpenSSL 3:** smoke de handshake mTLS contra SEFIN e SEFAZ-SP homologação em container Linux equivalente ao Railpack (`Node 22.23.5`).

> **Nota DP-FISCAL-001 / DA-01 (TRAVADA):** os 6 critérios acima permanecem **integralmente obrigatórios**, incluindo o critério 4 (PoC 3 `--live` de NF-e 55). Fica formalmente diferenciada **homologação técnica (Gate 0)** de **disponibilidade comercial (V1 × V2)**: a NF-e 55 é homologada tecnicamente na Etapa 0, mas permanece fora da entrega comercial V1 até o `GL2`. O lançamento comercial do Fiscal V1 exige ainda homologação integrada (`N2`), Gate de Produção Piloto (`GP`), onboarding por emitente (`RL-O`) e Gate de Lançamento V1 (`GL1`) (ver §6 e §10 de [`HUB_FISCAL_V1_ROADMAP_E_DECISAO_PRODUTO.md`](HUB_FISCAL_V1_ROADMAP_E_DECISAO_PRODUTO.md)).

**Critérios de No-Go / Reavaliação:** bloqueio insolúvel de mTLS/renegociação em container Linux do Railway contra SEFAZ-SP ou SEFIN, instabilidade estrutural impeditiva da biblioteca escolhida ou descoberta de exigência regulatória em SP que torne a manutenção própria incompatível com a capacidade do time.

---

## Parte 4 — Questionário Estruturado para Validação Contábil (SP + IBS/CBS)

Enviar os 7 blocos abaixo ao contador parceiro em São Paulo antes de travar os perfis fiscais da Etapa 1.

> **Questionário Complementar V1 (DP-FISCAL-001):** as perguntas adicionais específicas do lançamento conjunto NFS-e + NFC-e, rateio `detPag`/troco, validação de documentos externos e procedimentos sem NF-e 55 (`Q-V1-01` a `Q-V1-10`) estão na §13.2 de [`HUB_FISCAL_V1_ROADMAP_E_DECISAO_PRODUTO.md`](HUB_FISCAL_V1_ROADMAP_E_DECISAO_PRODUTO.md). Podem ser enviadas junto com estes 7 blocos, mas **não alteram** o critério 5 do Gate 0 (que segue sendo os 7 blocos abaixo).

### Bloco 1 — Serviços Veterinários, Banho & Tosa e Hospedagem (NFS-e Nacional)
1. Para estabelecimentos **Simples Nacional (ME/EPP)** em São Paulo, quais códigos exatos da LC 116 (`cTribNac`), códigos municipais (`cTribMun`, quando aplicável) e códigos **NBS 2.0** devemos parametrizar por padrão para:
   - Consulta clínica veterinária, exames, vacinação e cirurgias (ex.: `05.01` vs `05.02`)?
   - Banho, tosa e estética animal (ex.: `05.08`)?
   - Creche / hotelzinho / hospedagem pet (ex.: `05.08`)?
   - Serviço de leva-e-traz / transporte de pets (entra em `05.08` ou transporte municipal `16.xx`)?
2. Na NFS-e Nacional para Simples Nacional ME/EPP, o preenchimento de alíquota (`pAliq`) deve ser omitido (deixando a parametrização da SEFIN calcular) exceto quando houver retenção de ISS pelo tomador?
3. Há algum serviço típico de clínicas veterinárias em SP com **retenção de ISS** ou **Fator R** que exija campo/segregação adicional na NFS-e?
4. Como devemos configurar a Lei da Transparência (`totTrib` / `pTotTribSN`) para ME/EPP e MEI?

### Bloco 2 — Produtos de Pet Shop em São Paulo (NFC-e 65 / NF-e 55)
5. Com a **Portaria SRE nº 20/2026** (vigente desde **01/08/2026**, revogando o Anexo XII da Portaria CAT 68/2019), confirmamos que **rações para cães e gatos (`NCM 2309.10.00`)** no varejo paulista Simples Nacional agora saem com **`CFOP 5102` + `CSOSN 102`** (em vez de `5405`/`500`)?
6. Mesmo fora da ST em SP após 01/08/2026, o campo **`CEST 2200100`** deve ser enviado ou omitido na NFC-e/NF-e?
7. Quais categorias de produtos comuns em clínicas e pet shops de SP **permanecem sujeitas a ICMS-ST** (exigindo `CFOP 5405` + `CSOSN 500`) ou **PIS/COFINS monofásico / alíquota zero** (`CST 04` / `06` em vez de `49`) — ex.: medicamentos veterinários, antipulgas, xampus/cosméticos pet, higiene/limpeza?
8. Para o MVP Simples Nacional SP, quais `CSOSN` precisam estar disponíveis nos perfis fiscais (`102`, `500`, `101`, `300`, `400`, `900`)?

### Bloco 3 — Consumo Clínico Interno (`encounter_out`) e Comandas Mistas
9. Medicamentos, vacinas, anestésicos e insumos **aplicados durante consulta/cirurgia/internação** (registrados no Hub como consumo clínico `encounter_out` e cobrados dentro do atendimento) devem compor a base da **NFS-e de serviço veterinário** e **nunca** sair como NFC-e de venda de mercadoria — correto? Em quais hipóteses (ex.: entrega de caixa fechada de remédio para uso em casa) o item deve ser faturado como **mercadoria (NFC-e)**?
10. Em uma comanda mista (ex.: Consulta R$ 180 + Ração R$ 150 + Antipulgas R$ 70 = R$ 400), o split em **1 NFS-e de R$ 180 + 1 NFC-e de R$ 220** (preservando descontos rateados proporcionalmente e sem deduzir taxa de maquininha ou crédito de cliente) atende integralmente às normas de SP?

### Bloco 4 — Momento do Fato Gerador (Pacotes, Hotel Antecipado, Mensalidades e Adiantamentos)
11. Qual é o momento fiscal correto que devemos adotar como política padrão no Hub para:
    - **Venda de pacote pré-pago** (ex.: pacote de 4 banhos pago hoje e consumido ao longo de 30 dias): emitir NFS-e integral na compra/recebimento ou fracionada em cada sessão realizada (resgate R$ 0 no caixa)?
    - **Reserva/diária de hotel ou creche paga antecipadamente:** emitir no pagamento antecipado ou no check-out / conclusão da hospedagem?
    - **Serviço clínico concluído com pagamento a prazo / conta pendente (`leave_pending`):** emitir na conclusão do serviço (competência) independente do recebimento financeiro?
    - **Mensalidades/planos recorrentes (`series_invoice`):** emitir na emissão da fatura do período ou no vencimento/competência?

### Bloco 5 — Cancelamentos, Estornos Financeiros e Devolução de Mercadoria (`finNFe=4`)
12. Em SP, após o prazo de **30 minutos** da NFC-e (quando não cabe mais cancelamento `110111` nem substituição `110112`), o fluxo padrão para devolução total ou parcial de produto por consumidor final (CPF) é emitir **NF-e modelo 55 de entrada/devolução (`tpNF=0`, `finNFe=4`)** referenciando a chave da NFC-e em `<NFref><refNFe>` — correto?
13. Para essa NF-e de devolução de consumidor final (não contribuinte, Simples Nacional SP):
    - Qual **`CFOP`** usar para mercadoria sem ST (`1202`?) e com ST (`1411`?)?
    - Qual **`CSOSN`** usar na entrada de devolução (`102`, `500` ou `900`)?
    - Qual **`indPres`** (`1` ou `0`) e **`tPag`** (`90` — Sem Pagamento)?
    - Caso o tutor não tenha informado CPF na NFC-e original, quais dados mínimos de destinatário são exigidos na NF-e 55 de devolução (podendo usar os dados do próprio emitente em devolução anônima ou exigindo identificação do cliente)?
14. Para **estorno financeiro** (ex.: chargeback ou estorno parcial no cartão sem devolução de mercadoria ou de serviço efetivamente prestado), confirma-se que **não** se deve cancelar automaticamente a nota fiscal, exigindo análise caso a caso?

### Bloco 6 — Reforma Tributária IBS/CBS (Ato Conjunto RFB/CGIBS nº 7/2026)
15. Para nossos clientes **Simples Nacional** em SP:
    - **NFS-e Nacional (vigência 01/01/2027):** quais códigos `cIndOp`, `CST` e `cClassTrib` se aplicam a serviços veterinários (`05.01`/`05.02`) e banho e tosa/hotel (`05.08`)? Serviços veterinários enquadram-se em alguma redução específica da LC 214/2025 ou seguem tributação padrão/regra do Simples?
    - **NF-e / NFC-e (vigência 01/03/2027, `PL_010h` / NT 2026.005):** como preencher `tpRegimeIBSCBS`, `cAtivSN` e `gTribSN` para pet shops no Simples Nacional (incluindo optantes pelo recolhimento "por dentro" do DAS vs "por fora")?
    - **Devolução `finNFe=4` em 2027:** o grupo `<IBSCBS>` deverá espelhar a classificação do item da NFC-e original?

### Bloco 7 — Autônomos PF (Veterinário com CPF) e Limites de Regime
16. Para veterinários autônomos (CPF) que atendem no Hub em municípios paulistas: quais exigências práticas do **CNC** municipal existem hoje e qual documentação mínima precisamos exigir no onboarding antes de liberar emissão via e-CPF A1?
17. Há algum caso especial de **clínica veterinária optante pelo Lucro Presumido** em municípios paulistas **que aderiram** ao Emissor Nacional (fora da capital SP) que poderia ser elegível à NFS-e Nacional direta já na Fase 2, ou devemos restringir o piloto inicial exclusivamente a Simples Nacional / MEI?

---

## Parte 5 — Checklist Objetivo para Execução das PoCs 2 e 3 (Parceiro Fundador de São Paulo)

> **Pré-requisito de governança:** executar somente em ambiente de **Homologação (`tpAmb=2`)**, com autorização formal do Parceiro Fundador de SP, sem alterar código de produção nem o Financeiro (Gate 0 permanece fechado até conclusão de todos os itens e parecer contábil).

### 5.1 Pré-condições cadastrais do Parceiro Fundador (antes da sessão)
- [ ] **CNPJ paulista (`UF=SP`)** em Simples Nacional (preferencial) com **Inscrição Estadual (IE) ativa**.
- [ ] **Certificado e-CNPJ A1** válido (`.pfx` / `.p12`) do estabelecimento + titular/procurador com acesso presencial ou remoto autorizado (nunca trafegar `.pfx`/senha por WhatsApp ou e-mail em claro).
- [ ] **Credenciamento NF-e 55 em Homologação SP** confirmado no Portal da Fazenda SP (`https://portal.fazenda.sp.gov.br/servicos/nfe` → *Credenciamento*).
- [ ] **Credenciamento NFC-e 65 em Homologação SP** concluído no Portal NFC-e SP (`https://nfce.fazenda.sp.gov.br`).
- [ ] **CSC de Homologação** gerado no Portal NFC-e SP (*Gerenciar CSC → Ambiente de Testes / Homologação*):
  - [ ] `idCSC` (6 dígitos, ex.: `000001`) anotado.
  - [ ] `CSC Token` (16 a 36 caracteres) anotado — **conferido visualmente que NÃO é o CSC de Produção**.
- [ ] **Dados cadastrais confirmados com o contador/parceiro:** razão social, IE (somente números), código IBGE do município (`POC_CMUN`, ex.: `3550308` para São Paulo), CEP e série/numeração segura de teste em homologação (ex.: faixa alta não usada como `5001+` / `7001+` para evitar colisão de numeração de homologação anterior do parceiro).

### 5.2 Preparo seguro da estação e verificação prévia do harness
- [ ] Confirmar Node.js compatível (`^20.19.0 || >=22.12.0`, preferencialmente `22.x`).
- [ ] Rodar a bateria local sem rede antes de usar o certificado do parceiro:
  ```bash
  cd experiments/fiscal-poc
  npm run typecheck && npm run test:guards && npm run test:nfse:adapter && npm run test:nfse:idempotency && npm run poc:all:sim
  ```
- [ ] Preparar diretório temporário fora do repositório Git e posicionar o `.pfx`:
  ```bash
  mkdir -p ~/.local/petmi-fiscal-homolog && chmod 700 ~/.local/petmi-fiscal-homolog
  # copiar arquivo do parceiro para ~/.local/petmi-fiscal-homolog/parceiro.pfx
  chmod 600 ~/.local/petmi-fiscal-homolog/parceiro.pfx
  ```
- [ ] Definir estratégia de senha **sem histórico de shell**: usar prompt interativo sem eco ou arquivo `chmod 600 ~/.local/petmi-fiscal-homolog/pass.txt` via `POC_PFX_PASSWORD_FILE`.

### 5.3 Execução da PoC 2 — NFC-e modelo 65 (SEFAZ-SP Homologação)
- [ ] Executar `poc:2:nfce:live` apontando exclusivamente para homologação (`guards.ts` bloqueia produção):
  ```bash
  cd experiments/fiscal-poc
  POC_PFX_PATH="$HOME/.local/petmi-fiscal-homolog/parceiro.pfx" \
  POC_PFX_PASSWORD_FILE="$HOME/.local/petmi-fiscal-homolog/pass.txt" \
  POC_CNPJ="<CNPJ_14_DIGITOS>" \
  POC_IE="<IE_SOMENTE_DIGITOS>" \
  POC_CMUN="<IBGE_7_DIGITOS>" \
  POC_CSC_ID="<ID_CSC_6_DIGITOS>" \
  POC_CSC_TOKEN="<TOKEN_CSC_HOMOLOGACAO>" \
  npm run poc:2:nfce:live
  ```
- [ ] **Verificações obrigatórias de sucesso (PoC 2):**
  - [ ] Autorização síncrona da NFC-e modelo 65 (`cStat=100`, protocolo `nProt` retornado pela SEFAZ-SP Homologação).
  - [ ] Recuperação de `UNKNOWN` via `NFeConsultaProtocolo4` confirmada com conferência de `digVal` e zero duplicidade.
  - [ ] DANFC-e 80mm gerado localmente (`out/poc2-danfce-80mm-live.pdf`), **QR Code lido por celular/leitor real** abrindo a consulta pública de **Homologação** da SEFAZ-SP.
  - [ ] Contingência off-line (`tpEmis=9`, QR Code) + transmissão posterior + cancelamento por substituição (`110112`) aceitos pela SEFAZ-SP Homologação.
  - [ ] Cancelamento padrão (`110111`) da NFC-e normal aceito (`cStat=135` / `101`).
  - [ ] Inutilização de numeração (`NFeInutilizacao4`) aceita pela SEFAZ-SP Homologação.
  - [ ] Arquivo `out/poc2-result-live.json` salvo com a chave da NFC-e autorizada (necessária para a PoC 3).

### 5.4 Execução da PoC 3 — NF-e modelo 55 + Devolução `finNFe=4` (SEFAZ-SP Homologação)

> **DP-FISCAL-001:** a PoC 3 é **preservada como investigação técnica** (entrega comercial da NF-e 55 na V2). Este checklist **não muda**. Recomenda-se executá-la na **mesma sessão** da PoC 2 (que é o caminho crítico do Fiscal V1). Um `PASS` aqui **não** expõe NF-e 55 no produto.
- [ ] Executar `poc:3:nfe:live` usando o mesmo `.pfx`/CNPJ/IE da PoC 2 (consome automaticamente a chave da NFC-e gerada em `out/poc2-result-live.json`, ou informar via `POC_NFCE_REF_CHAVE`):
  ```bash
  cd experiments/fiscal-poc
  POC_PFX_PATH="$HOME/.local/petmi-fiscal-homolog/parceiro.pfx" \
  POC_PFX_PASSWORD_FILE="$HOME/.local/petmi-fiscal-homolog/pass.txt" \
  POC_CNPJ="<CNPJ_14_DIGITOS>" \
  POC_IE="<IE_SOMENTE_DIGITOS>" \
  POC_CMUN="<IBGE_7_DIGITOS>" \
  npm run poc:3:nfe:live
  ```
- [ ] **Verificações obrigatórias de sucesso (PoC 3):**
  - [ ] NF-e modelo 55 normal autorizada em Homologação SP + recuperação de `UNKNOWN` via `NFeConsultaProtocolo4` confirmada.
  - [ ] DANFE A4 gerado localmente (`out/poc3-danfe-a4-live.pdf`) com chave, protocolo e valores consistentes com o XML.
  - [ ] Carta de Correção Eletrônica (`CC-e 110110`) registrada + DACCe PDF gerado.
  - [ ] Cancelamento (`110111`) da NF-e normal registrado pela SEFAZ-SP Homologação.
  - [ ] **NF-e de devolução (`finNFe=4`, `tpNF=0`) referenciando em `<NFref><refNFe>` a chave da NFC-e autorizada na PoC 2** autorizada pela SEFAZ-SP Homologação + DANFE da devolução gerado. *(Cancelar também a NF-e de devolução se configurado no script ou via evento de cancelamento em homologação para não deixar pendência lógica de teste).*
  - [ ] Inutilização de numeração NF-e 55 aceita pela SEFAZ-SP Homologação.

### 5.5 Encerramento, limpeza e checklist final do Gate 0
- [ ] **Limpeza imediata de credenciais na estação:**
  ```bash
  rm -rf ~/.local/petmi-fiscal-homolog
  ```
- [ ] **Rotação pós-teste (opcional com o parceiro):** revogar ou rotacionar o CSC de Homologação usado na sessão no Portal NFC-e SP.
- [ ] **Higiene de repositório:** rodar `git status` para confirmar que `experiments/fiscal-poc/out/` continua 100% fora do Git e não há nenhum `.pfx`, `.pem`, `.key`, `.env` ou XML/PDF real em áreas versionadas.
- [ ] **Sanitização dos resultados:** atualizar `docs/architecture/HUB_FISCAL_POC_ETAPA0_REPORT.md` apenas com evidências sanitizadas (nunca colar CNPJ completo/IE/endereço/chaves não mascaradas ou XMLs brutos do parceiro).
- [ ] **Fechamento do Gate 0:** anexar parecer formal assinado do contador para os 7 blocos da Parte 4 + resultado do smoke mTLS em container Linux/Node 22 → somente após todos `PASS`, submeter aprovação do Gate 0 para abrir o ADR definitivo (`ADR_HUB_FISCAL.md`) e iniciar a Etapa 1.
