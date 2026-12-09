# PetMi Hub — Modelo comercial

**Fonte de verdade** para decisões de produto, arquitetura, assinaturas, billing, entitlements, contratação de módulos e extensões.

| Campo | Valor |
|-------|--------|
| Escopo | PetMi Hub (SaaS da organização) |
| Idioma | pt-BR |
| Atualizado | 2026-12-07 |
| Status do documento | Visão consolidada; mistura decisões comerciais e diagnóstico técnico |

**Não confundir** este documento com:

- [`HUB_FINANCIAL_MODEL.md`](./HUB_FINANCIAL_MODEL.md) — financeiro operacional da clínica (cobrança ao tutor).
- Pacotes de serviço (`hub_packages` / `hub_subscriptions`) — billing do negócio ao tutor.
- Adicionais de serviço / porte (`is_addon`, matriz de preços) — preço operacional ao tutor, não Extensão SaaS.

Documentos históricos de implementação: [`HUB_PLATFORM_SUBSCRIPTION_PLAN.md`](./HUB_PLATFORM_SUBSCRIPTION_PLAN.md), [`HUB_FOUNDER_BILLING_RUNBOOK.md`](./HUB_FOUNDER_BILLING_RUNBOOK.md).

---

## Legenda de status

| Tag | Significado |
|-----|-------------|
| `DEFINED` | Decisão comercial estabelecida |
| `PROPOSED` | Proposta ainda sujeita à aprovação |
| `IMPLEMENTED` | Comprovadamente implementado no repositório |
| `PARTIAL` | Parcialmente implementado |
| `PLANNED` | Roadmap futuro |
| `TBD` | Definição pendente |

Quando comercial e técnico divergem, ambos os status aparecem na mesma linha.

---

## Glossário

| Termo | Significado |
|-------|-------------|
| **Plano de assinatura** | Capacidade base (usuários, unidades) e pacote de direitos comerciais da organização |
| **Módulo operacional** | Área de negócio com fluxos próprios (Clínica, Banho e Tosa, Hotel & Creche, Leva e Traz, futuro Varejo) |
| **Extensão** | Recurso complementar SaaS (nomenclatura comercial). Internamente pode permanecer `addon` / add-on |
| **Ampliação de capacidade** | Usuários, unidades, armazenamento etc. além do plano |
| **Consumo adicional** | Uso excedente de franquias (mensagens, documentos, IA, streaming) |
| **Entitlement comercial** | O que a empresa contratou |
| **RBAC** | O que um usuário específico pode fazer |
| **Addon de serviço** | Extra operacional cobrado ao tutor (ex.: banho no dia) — **não** é Extensão SaaS |

As cinco categorias de monetização são **independentes** e não devem ser confundidas entre si nem com permissões de usuário.

---

## 1. Visão comercial

**Status comercial:** `DEFINED`

O PetMi Hub é uma plataforma modular de gestão para empresas do segmento pet.

O modelo **não** é exclusivo de clínicas veterinárias. Atende profissionais autônomos, centros de estética animal, hotéis, creches, transporte pet, pet shops e operações mistas.

Monetização em cinco categorias:

1. Planos de assinatura
2. Módulos operacionais
3. Extensões (addons)
4. Ampliação de capacidade
5. Consumo adicional

Contratação comercial ≠ sistema de permissões (RBAC).

---

## 2. Planos de assinatura

**Status comercial:** `DEFINED` (referência atual)  
**Status técnico:** `PARTIAL` — catálogo pago existe; Enterprise ausente; vitrine ainda acoplada a `vet_solo` / slug `solo` = Essencial

| Plano | Mensalidade | Usuários | Unidades | Módulos operacionais |
|-------|------------:|---------:|---------:|----------------------|
| Solo | R$ 69,00 | 2 | 1 | 1 módulo à escolha |
| Essencial | R$ 149,00 | 5 | 1 | Todos os módulos disponíveis |
| Expansão | R$ 297,00 | 20 | 3 | Todos os módulos disponíveis |
| Rede | R$ 497,00 | 50 | 10 | Todos os módulos disponíveis |
| Enterprise | Sob consulta | Personalizado | Personalizado | Conforme contrato |

Valores e limites acima são a **referência comercial atual**. Divergências com o código estão na [seção 13](#13-diagnóstico-do-repositório).

### 2.1. Substituição do Vet Solo por Solo

**Status comercial:** `DEFINED`  
**Status técnico:** `PARTIAL` — slug/SKU interno permanece `vet_solo`; UI e seeds ainda dizem “Vet Solo”

- O conceito comercial **Vet Solo** é substituído por **Solo**.
- Solo **não** é exclusivo para veterinários.
- O cliente escolhe **um módulo operacional principal** incluso na mensalidade e pode contratar módulos adicionais sem migrar de plano.
- Exemplos de clientes: veterinário autônomo; clínica pequena; banho e tosa; hotel/creche; transporte pet.
- O módulo principal determina os direitos comerciais de acesso às funcionalidades operacionais correspondentes.
- **Não** assumir que a troca do nome comercial exige alteração imediata de identificadores internos, registros existentes ou assinaturas legadas.

### 2.2. Módulos adicionais no Solo

**Status comercial:** `PROPOSED` (preços de referência)  
**Status técnico:** não implementado — não há checkout de módulo avulso

| Módulo | Mensalidade adicional |
|--------|----------------------:|
| Clínica Veterinária | R$ 39,90 |
| Banho e Tosa | R$ 39,90 |
| Hotel & Creche | R$ 39,90 |
| Leva e Traz | R$ 19,90 |

Leva e Traz tem valor inferior por escopo mais específico.

Exemplos de composição:

| Composição | Total |
|------------|------:|
| Solo + Banho e Tosa | R$ 69,00 |
| Solo + Banho e Tosa + Leva e Traz | R$ 88,90 |
| Solo + Banho e Tosa + Hotel & Creche | R$ 108,90 |
| Solo + Clínica + Banho e Tosa + Hotel & Creche | R$ 148,80 |
| Solo com os quatro módulos atuais | R$ 168,70 |

Quando a composição se aproximar ou ultrapassar o Essencial, poderá existir **recomendação** de upgrade (`PLANNED`). Upgrade **não** é automático sem autorização do cliente.

---

## 3. Módulos operacionais

**Status comercial:** `DEFINED` (quatro módulos atuais + varejo futuro)  
**Status técnico:** `PARTIAL` — ver mapeamento na seção 13

Um módulo operacional é uma área de negócio com funcionalidades, processos e fluxos próprios.

### 3.1. Clínica Veterinária

Inclui, conforme disponibilidade no produto: consultas, prontuários, anamneses, procedimentos, prescrições, exames, vacinação, cirurgias, internações, acompanhamento clínico.

**Técnico:** módulo SaaS `clinic` — `IMPLEMENTED` no produto (escopo clínico amplo já entregue; detalhe operacional fora deste doc).

### 3.2. Banho e Tosa

Agendamento, check-in, fila operacional, etapas de atendimento, controle de serviços, finalização, entrega, histórico operacional.

**Técnico:** módulo SaaS `grooming` — `IMPLEMENTED` / `PARTIAL` conforme fases em [`HUB_GROOMING_OPERATIONAL_PLAN.md`](./HUB_GROOMING_OPERATIONAL_PLAN.md).

### 3.3. Hotel & Creche

**Status comercial:** `DEFINED` — **um único módulo comercial**. Não separar Hotel e Creche em contratações independentes.

Abrange hospedagem, creche, reservas, check-in/out, suítes, atividades, alimentação, medicações, pertences, acompanhamento da estadia.

**Técnico:** módulo SaaS `boarding` — `IMPLEMENTED` (modalidades hotel/creche na mesma base). Ver [`HUB_BOARDING_OPERATIONAL_PLAN.md`](./HUB_BOARDING_OPERATIONAL_PLAN.md).

### 3.4. Leva e Traz

**Status comercial:** `DEFINED` — módulo operacional **independente** (não é Extensão nem “extra de banho e tosa”).

Transporte de pets, agenda, motoristas, coletas/entregas, rotas, acompanhamento operacional.

**Técnico:** hoje é **área do plano** (`leva_traz`), não slug em `ALL_HUB_MODULES` — divergência documentada na seção 13. Ver [`HUB_PICKUP_DELIVERY_OPERATIONAL_PLAN.md`](./HUB_PICKUP_DELIVERY_OPERATIONAL_PLAN.md).

### 3.5. Futuro módulo — Vendas de Balcão / Varejo

**Status comercial:** `PLANNED` (nome provisório)  
**Status técnico:** não existe como módulo SaaS

Identificação provisória: **Vendas de Balcão / Varejo**. Nomes candidatos (não definitivos): Loja, Varejo, Balcão, PDV.

Visão futura (não aprovada para implementação): PDV, interface de balcão, códigos de barras, catálogo, carrinho, descontos/promoções, trocas/devoluções, vendedores, comissões, integração com estoque/caixa/financeiro, histórico, relatórios, integrações fiscais e de pagamento via Extensões.

Regras travadas:

- **Venda Rápida** permanece na estrutura **transversal** do Hub; não remover dos clientes atuais.
- Reutilizar domínios existentes de estoque, produtos, comandas, pagamentos, caixa e financeiro — sem segundo sistema financeiro/estoque.
- Sem duplicidade de receitas, movimentações ou pagamentos.
- Integrações fiscais e maquininhas **não** inclusas automaticamente neste módulo.
- Precificação e inclusão nos planos: `TBD`.
- “Todos os módulos” nos planos atuais **não** concede automaticamente módulos futuros.

---

## 4. Funcionalidades transversais

**Status comercial:** `DEFINED`  
**Status técnico:** majoritariamente `IMPLEMENTED` sob `hub_core` (+ RBAC)

Todos os planos possuem estrutura básica para administrar o estabelecimento, independentemente do módulo operacional contratado, conforme aplicabilidade:

- Visão geral, Agenda, Tutores, Pets, Serviços, Produtos, Equipe
- Orçamentos, Comandas, **Venda Rápida**, Caixa, Financeiro, Estoque
- Relatórios básicos, Histórico de atendimentos, Configurações, Permissões

Essas áreas **não** são módulos operacionais comerciais só por terem item na navegação.

Respeitam cumulativamente: módulos contratados, limites do plano, permissões do usuário, unidade de atuação, isolamento entre empresas.

Exemplo: estabelecimento só com Banho e Tosa administra agenda, pagamentos, estoque e financeiro **sem** contratar Clínica.

---

## 5. Extensões (addons)

**Nomenclatura comercial:** Extensões (`DEFINED`)  
**Nomenclatura técnica interna:** pode permanecer `addons` / add-on  
**Status técnico do catálogo:** quase ausente — ver seção 13

Extensões ampliam capacidade, automação ou conveniência. Não são produtos independentes do ecossistema PetMi e **não** se confundem com módulos operacionais.

### 5.1. Assina

**Comercial:** `DEFINED` (conceito) · **Técnico:** `PLANNED`  
Assinatura digital integrada. Possíveis: provedores, documentos veterinários, prescrições, exames, encaminhamentos, autenticidade, histórico.  
Cobrança sugerida: por profissional, com franquias/pacotes.  
Não confundir com imagem de assinatura/carimbo. Geração básica de documentos não depende desta Extensão.

### 5.2. Fiscal

**Comercial:** `DEFINED` como Extensão/add-on · **Técnico:** `PARTIAL`  
Emissão/gestão fiscal (NFS-e, NF-e, NFC-e quando aplicável), cancelamentos, histórico, exportação, provedores.  
Cobrança sugerida: por CNPJ emissor, franquias e consumo.  
No código: contratos tipados em `backend/src/modules/hub/fiscal/contracts/commercial.ts`; enforcement de franquia `disabled`; ADR-F06 em [`ADR_HUB_FISCAL_FUNDACAO.md`](./ADR_HUB_FISCAL_FUNDACAO.md). Contratar o add-on **nunca** libera produção fiscal sozinha.

### 5.3. Conecta

**Comercial:** `DEFINED` · **Técnico:** `PLANNED` (POC de voz existe à parte)  
Integrações externas e automações (assistentes, APIs, webhooks, ferramentas de terceiros).  
A antiga proposta **Voz** incorpora-se ao Conecta — **não** criar Extensão comercial separada para comandos de voz.  
POC Alexa: [`HUB_VOICE_POC_HANDOFF.md`](./HUB_VOICE_POC_HANDOFF.md). MCP/assistente: [`HUB_ACTION_ENGINE_MCP_POC.md`](./HUB_ACTION_ENGINE_MCP_POC.md).  
Cobrança sugerida: assinatura + consumo/integração.

### 5.4. Copiloto

**Comercial:** `DEFINED` · **Técnico:** `PLANNED`  
IA nativa do Hub (transcrição, anamnese, estruturação clínica, resumos, assistência operacional/gerencial).  
Respeita módulos contratados e RBAC. Cobrança sugerida: assinatura + franquia + consumo. Sem uso ilimitado implícito.

### 5.5. Comunica

**Comercial:** `DEFINED` · **Técnico:** `PARTIAL` (manual) / `PLANNED` (automação paga)  
WhatsApp, confirmações, lembretes, avisos, vacinação, hospedagem, cobranças, campanhas, pós-atendimento.  
Cobrança sugerida: por número/unidade + franquia/consumo.  
Hoje: click-to-chat `wa.me` sem custo ([`HUB_COMMUNICATION_WHATSAPP_PLAN.md`](./HUB_COMMUNICATION_WHATSAPP_PLAN.md)). Comunicação manual/links **não** exigem a Extensão.

### 5.6. Recebe

**Comercial:** `DEFINED` · **Técnico:** `PLANNED`  
Maquininhas, adquirentes, provedores, PIX integrado, conciliação, automação de recebimentos.  
Cobrança sugerida: por estabelecimento/conta/terminal/integração.  
Registro manual de pagamentos e caixa/financeiro básico **continuam sem** esta Extensão. Não incluir automaticamente em planos superiores.

### 5.7. Agenda Online

**Comercial:** `DEFINED` · **Técnico:** `PLANNED`  
Autoagendamento público: disponibilidade, serviços, profissionais, regras, antecedência, cancelamentos.  
Cobrança sugerida: por unidade ou cobertura contratada.

### 5.8. Fideliza

**Comercial:** `DEFINED` · **Técnico:** `PLANNED`  
Fidelidade, pontuação, recompensas, indicações, recorrência, campanhas.  
Não confundir com CRM básico. Cobrança sugerida: por empresa (escala `TBD`).

### 5.9. Visão

**Comercial:** `DEFINED` · **Técnico:** `PLANNED`  
BI avançado, comparativos, rentabilidade, multiunidade, tendências, indicadores personalizados.  
Relatórios básicos permanecem nos planos. Recursos de IA com custo variável têm regras de consumo próprias.  
Cobrança sugerida: por empresa (escala `TBD`).

### 5.10. Ao Vivo

**Comercial:** `DEFINED` (roadmap) · **Técnico:** `PLANNED`  
Câmeras, tempo real, compartilhamento com tutores, controle de acesso, disponibilidade por período/estadia.  
Cobrança sugerida: por câmera, unidade ou pacote. Considerar streaming, armazenamento e infraestrutura.

---

## 6. Distribuição comercial das extensões

**Status comercial:** `DEFINED` (estratégia) — **não** declara disponibilidade técnica

| Extensão | Solo | Essencial | Expansão | Rede |
|----------|------|-----------|----------|------|
| Assina | Pago | Pago | Pago | Pago |
| Fiscal | Pago | Pago | Pago | Pago |
| Conecta | Pago | Pago | Pago | Pago |
| Copiloto | Pago | Pago | Pago | Pago |
| Comunica | Pago | Pago | Pago | Pago |
| Recebe | Pago | Pago | Pago | Pago |
| Agenda Online | Pago | Pago | Incluso | Incluso |
| Fideliza | Pago | Pago | Pago | Incluso |
| Visão | Pago | Pago | Incluso | Incluso |
| Ao Vivo | Pago | Pago | Pago | Pago |

Enterprise: composição personalizada.

### 6.1. Proteção de margem

**Status:** `DEFINED`

Planos superiores **não** incluem indiscriminadamente Extensões com custo recorrente para a PetMi.

Considerar: custos fixos de fornecedores, por integração/unidade/usuário/terminal/documento/mensagem/IA/armazenamento/streaming, infraestrutura, suporte, impostos e margem.

Exemplo: Expansão (R$ 297, 3 unidades) **não** recebe automaticamente maquininhas em todas as unidades. Plano e Extensão Recebe são direitos distintos.

### 6.2. Precificação das extensões

**Status:** `TBD` (valores) · modelos sugeridos `PROPOSED`

Não transformar estimativas anteriores em preços oficiais. Modelos possíveis: mensalidade fixa; por usuário/profissional/unidade/CNPJ/integração/terminal/câmera; franquia; pacotes; excedente.

### 6.3. Descontos comerciais

**Status:** `PROPOSED`

| Plano | Desconto sugerido |
|-------|------------------:|
| Solo | 0% |
| Essencial | 0% |
| Expansão | 5% |
| Rede | 10% |
| Enterprise | Negociável |

Não aplicar automaticamente a custos de terceiros, repasses ou consumo excedente.

---

## 7. Ampliação de capacidade

**Status:** `PLANNED` / `TBD`

Tratar separadamente de módulos e Extensões. Exemplos: usuários, unidades, armazenamento, integrações, limites operacionais futuros.

Ainda a definir: quais planos podem contratar; valores; máximos; quando recomendar upgrade; limites rígidos vs flexíveis; reduções de capacidade.

Não cobrar capacidade sem aprovação comercial.

**Técnico hoje:** limites `max_units` / `max_users` no plano; sem SKU de “capacidade adicional”; convites pendentes não entram na contagem de usuários.

---

## 8. Consumo adicional

**Status:** `PLANNED`

Direito de acesso à Extensão ≠ direito de consumo ilimitado.

Arquitetura futura: franquias, acumulado, renovação, pacotes, limites, alertas, excedentes, bloqueios controlados, rastreabilidade.

Exemplos: mensagens (Comunica), minutos de transcrição (Copiloto), documentos (Fiscal/Assina), integrações (Conecta), streaming (Ao Vivo).

**Técnico hoje:** shapes de franquia fiscal tipados, sem enforcement; demais Extensões sem contadores comerciais.

---

## 9. Entitlements e permissões

**Status comercial:** `DEFINED`  
**Status técnico:** `PARTIAL` — entitlements de módulo/área/capacidade `IMPLEMENTED`; Extensões/consumo `PLANNED`

### Entitlements comerciais

Determinam o que a empresa contratou: plano, módulos, Extensões, capacidade, franquias, consumo, cobertura por unidade, vigência.

### RBAC

Determinam o que um usuário pode acessar/executar: perfis, permissões, áreas, unidades autorizadas, ações.

Contratar Clínica + Copiloto **não** libera IA em prontuários para todos os usuários.

Acesso efetivo (ordem conceitual):

1. Direito comercial da empresa  
2. Cobertura contratual da unidade (quando aplicável)  
3. Dependências funcionais  
4. Permissões do usuário  
5. Disponibilidade do recurso  
6. Limites e franquias  

Validações comerciais **não** existem só no frontend. No código atual: `requirePermission` **e** `requireHubEntitlement` (backend autoridade; FE espelha).

---

## 10. Ciclo de vida comercial

**Status:** requisitos futuros `PLANNED` (parcialmente coberto por checkout MP + soft-lock)

Cenários a cobrir: contratação de plano; alteração do módulo principal do Solo; contratação/cancelamento de módulo e Extensão; upgrade/downgrade; alteração de limites; trial; inadimplência; reativação; renovação; mudança de preços; assinaturas legadas; benefícios especiais.

Versionar preços/planos para evitar alteração retroativa indevida.

### 10.1. Preservação dos dados

Cancelamento de módulo/Extensão ou downgrade **não** exclui automaticamente dados históricos.

Considerar: prontuários, documentos, financeiro, pagamentos, vendas, auditoria, exportação, atendimentos em andamento, reservas futuras, retenção legal.

Definir futuramente o que fica só em consulta vs o que fica bloqueado para escrita. Alterações comerciais não podem comprometer integridade financeira, clínica ou operacional.

**Técnico hoje:** `access_mode` `read_history` / `soft_lock` / `full` em assinatura; sem regras finas por módulo cancelado.

---

## 11. Parceiros Fundadores

**Status comercial:** `DEFINED` (capacidade de condições especiais) · **Técnico:** `IMPLEMENTED` via `is_beta` / overrides

O modelo futuro deve suportar condições especiais **sem** regras rígidas espalhadas no código.

Possíveis: gratuidade temporária; descontos personalizados; acesso antecipado; trial; beta; vigência determinada/indeterminada.

Não assumir benefício vitalício sem formalização. Separar benefícios promocionais dos direitos padrão dos planos.

Operação atual: [`HUB_FOUNDER_BILLING_RUNBOOK.md`](./HUB_FOUNDER_BILLING_RUNBOOK.md) — sem cobrança automática ao expirar `beta_free_until`; preço especial = `override_monthly_cents`.

**Atenção de nomenclatura:** “Parceiro Fundador” também aparece em docs fiscais de homologação (SP). Não misturar com o plano comercial `beta`.

---

## 12. Diretrizes de produto

**Status:** `DEFINED`

- Cobrar por expansão, automação e conveniência — não pela fragmentação artificial do básico.
- Empresas pequenas usam o Hub sem funcionalidades desnecessárias.
- Sustentabilidade financeira das integrações.
- Evitar consumo ilimitado sem validação de custos.
- Evitar dependência desnecessária entre Extensões.
- Não duplicar domínios operacionais.
- Preservar experiência integrada entre módulos.
- Modularidade sem contratação excessivamente complexa.
- Diferenciar disponibilidade técnica de disponibilidade comercial.
- Não divulgar futuro como entregue.

---

## 13. Diagnóstico do repositório

Análise baseada no código e nas migrations presentes no branch de trabalho (Hub). **Não inventa** tabelas, endpoints ou estruturas inexistentes.

### 13.1. Onde os planos são definidos

| Camada | Local | Papel |
|--------|-------|-------|
| DB | `hub_platform_plans` (migrations `082`, `119`, `140`) | Catálogo persistido |
| Backend | `backend/src/modules/hub/hubPlanDefaults.ts` (`LAUNCH_PAID_CATALOG`, `PLAN_CONFIG_BY_SLUG`) | Fallback canônico + merge com DB |
| Frontend | `apps/hub-web/src/constants/hubLaunchPlans.ts`, `hubPlanCompare.ts`, páginas `/planos` e `/hub/assinatura` | Vitrine e comparação |
| API | `GET /api/hub/subscription/plans`, `hubSubscriptionService.ts` | Lista pública / `paid_plans` |
| Flag | `HUB_SUBSCRIPTION_MODE` = `beta_only` (default) \| `catalog` | Filtra o que a API devolve como catálogo público |

### 13.2. Identificação atual do Vet Solo

| Aspecto | Valor atual |
|---------|-------------|
| Slug | `vet_solo` |
| Nome comercial no código/DB | “Vet Solo” |
| ID fixo | `VET_SOLO_PLAN_ID` = `a1000000-0000-4000-8000-000000000005` |
| Preço | R$ 69,00 (`6900` centavos) |
| Limites | 1 unidade (“área de atendimento”), 2 usuários |
| Módulos default | `hub_core`, `clinic` |
| Áreas desabilitadas | `banho_tosa`, `hotel_creche`, `leva_traz`, `recepcao` |
| `locked_modules` | `true` no `plan_config` — **sem enforcement dedicado** além de `enabled_modules` |

**Confusão de slug:** o plano **Essencial** usa slug `solo`. O novo nome comercial **Solo** colide semanticamente com esse slug legado.

### 13.3. Limites

- `max_units` / `max_users` em `hub_platform_plans`.
- Enforcement: `assertCanCreateUnit`, `assertCanInviteUser` em `hubEntitlements.ts`.
- Beta (`is_beta`) **ignora** limites e checagens de módulo.
- Contagem de usuários: `clinic_users` com `status = 'active'` (convites pendentes não contam).
- `limits_exceeded` na sessão é informativo; não derruba acesso pós-downgrade automaticamente.

### 13.4. Módulos habilitados

- Catálogo SaaS: `ALL_HUB_MODULES` = `hub_core`, `clinic`, `grooming`, `boarding`.
- Persistência: `clinic_hub_subscriptions.enabled_modules` (`text[]`); `hub_core` sempre normalizado.
- Seeds em `hub_platform_modules` com `maps_to_entitlement` (`module.*`); enforcement **não** lê essa tabela — usa strings em `enabled_modules`.
- `monthly_price_cents` dos módulos operacionais: `NULL` (sem preço avulso).
- Defaults por plano: `defaultModulesForPlanSlug()` lê `PLAN_CONFIG_BY_SLUG` (código), não necessariamente `plan_config` do DB no momento da gravação.

### 13.5. Estrutura de Extensões / addons SaaS

- **Não há** catálogo comercial de Extensões (Assina, Conecta, Copiloto, etc.) no DB ou no FE.
- **Fiscal:** único add-on com contratos tipados (`FiscalCommercialGrant`, `model: 'addon_ready'`, `enforcement: 'disabled'`).
- “Addons” de agenda/serviço (`is_addon`, porte) são **operacionais ao tutor**, não Extensões SaaS.

### 13.6. Entitlements

Arquivo central: `backend/src/modules/hub/hubEntitlements.ts`.

- Snapshot: `getClinicEntitlementSnapshot` (plano, módulos, áreas, usage, `access_mode`).
- Códigos 403: `MODULE_NOT_ENABLED`, `PLAN_AREA_DISABLED`, `PLAN_LIMIT_UNITS`, `PLAN_LIMIT_USERS`, `PLAN_SOFT_LOCK`, `PLAN_READ_HISTORY`.
- FE: `useHubEntitlements`, `HubEntitlementGuard` (espelho; ausência de subscription no storage libera navegação no cliente).

### 13.7. Relação com RBAC

Camadas separadas, tipicamente: autenticação → `requirePermission(...)` → `requireHubEntitlement(...)`.

Plano não concede permissão de usuário; papel não amplia o plano. Ver [`PERMISSIONS_ROADMAP.md`](./PERMISSIONS_ROADMAP.md).

Roadmap de entitlements cita `module.vet_match`, `module.marketplace`, `module.crm`, `module.bi` — **sem seed** em `hub_platform_modules` do Hub.

### 13.8. Acesso por unidade

- Limite de quantidade de unidades pelo plano.
- Isolamento multi-tenant por `clinic_id` / unidade nas rotas Hub.
- **Não há** entitlement de Extensão/módulo por unidade (cobertura unitária comercial = `PLANNED`).
- Vet Solo trata a unidade obrigatória como “área de atendimento” na UX (`hubPlanUnitLine`).

### 13.9. Billing SaaS

- Checkout Mercado Pago (preapproval) + webhook.
- Valor: `chargeAmountCents(preço_plano, override_monthly_cents)`.
- Status: `beta`, `trialing`, `active`, `past_due`, `canceled`, `pending_payment`.
- Soft-lock / graça: ver runbook Fundador.
- Sem billing de módulos avulsos, Extensões, capacidade extra ou consumo.

### 13.10. Frontend vs backend

| Preocupação | Frontend | Backend |
|-------------|----------|---------|
| Catálogo | Constantes + merge API | DB + `LAUNCH_PAID_CATALOG` |
| Gate de rotas | `HubEntitlementGuard` / sidebar | Middlewares por módulo/área |
| Autoridade | Espelho | Sim |
| Matriz comparativa | Hardcoded em `hubPlanCompare.ts` | Não gera a matriz |

### 13.11. Regras hardcoded

- Preços/limites triplicados (DB, BE, FE).
- Mapa rota → módulo/área no FE.
- Matriz de comparação FE.
- Condicional `slug === 'vet_solo'` para rótulo de unidade.
- `PLAN_CONFIG_BY_SLUG` como fonte de `enabled_modules` na contratação.

### 13.12. Assinaturas legadas / Fundador

- Backfill migration `082`: clínicas existentes → `beta` com módulos completos.
- Migration `140` não altera assinaturas existentes.
- Compatibilidade com SELECT legado se colunas MP/`plan_config` faltarem.
- Beta com `is_beta=true` **bypassa** enforcement de módulo mesmo se `enabled_modules` for reduzido no admin.

### 13.13. Status técnico das Extensões e módulos futuros

| Item | Status técnico | Evidência |
|------|----------------|-----------|
| Clínica / Banho / Hotel&Creche | `IMPLEMENTED` | Módulos `clinic` / `grooming` / `boarding` + UI/rotas |
| Leva e Traz | `IMPLEMENTED` como área; não como módulo SKU | `planArea: 'leva_traz'` |
| hub_core / Venda Rápida | `IMPLEMENTED` | Core + `QuickSaleDrawer` etc. |
| Fiscal | `PARTIAL` | Contratos + feature flag + Gate 0 |
| Comunica (automação) | `PARTIAL` / `PLANNED` | Só `wa.me` |
| Conecta / Voz | `PARTIAL` POC | Flags env Alexa/MCP |
| Assina, Copiloto, Recebe, Agenda Online, Fideliza, Visão, Ao Vivo | `PLANNED` | Sem catálogo/código comercial |
| Vendas de Balcão | `PLANNED` | — |
| Enterprise | Ausente | Fora de `LAUNCH_PAID_CATALOG` |

### 13.14. Diagrama do estado atual

```mermaid
flowchart TB
  plans[hub_platform_plans]
  sub[clinic_hub_subscriptions]
  mods[enabled_modules]
  ent[hubEntitlements]
  rbac[requirePermission]
  fe[useHubEntitlements]
  plans --> sub
  sub --> mods
  sub --> ent
  ent --> api403[PlanEntitlementError]
  rbac --> api403
  sub --> session[session subscription]
  session --> fe
```

---

## 14. Divergências relevantes

Para cada item: atual → esperado → arquivos → risco → dependências → prioridade sugerida.

### D1 — Nome Solo vs Vet Solo

| Campo | Conteúdo |
|-------|----------|
| Atual | Nome “Vet Solo”, slug `vet_solo`, copy veterinária; slug `solo` = Essencial |
| Esperado | Nome comercial **Solo**, não exclusivo vet; 1 módulo à escolha |
| Arquivos | `hubPlanDefaults.ts`, `hubLaunchPlans.ts`, `HubPlansPage.tsx`, `HubAssinaturaPage.tsx`, migration `140`, `HUB_PLATFORM_SUBSCRIPTION_PLAN.md` |
| Risco | Confusão de marketing e de slug (`solo` vs Solo); impacto em assinaturas se renomear sem mapeamento |
| Dependências | Decisão de manter slug interno `vet_solo` vs migração |
| Prioridade | Alta (produto/comunicação); média (código, se só display) |

### D2 — Módulos avulsos no Solo

| Campo | Conteúdo |
|-------|----------|
| Atual | Vet Solo fixo em clínica; demais planos com todos os módulos; sem preço de módulo |
| Esperado | Módulo principal + add-ons mensais `PROPOSED` |
| Arquivos | `PLAN_CONFIG_BY_SLUG`, `hub_platform_modules`, subscription checkout |
| Risco | Solo com 4 módulos pode superar Essencial (R$ 168,70 vs R$ 149) — política de recomendação necessária |
| Dependências | Billing de linha de item; UI de composição; enforcement de `locked_modules` |
| Prioridade | Alta para go-to-market Solo |

### D3 — Leva e Traz como módulo

| Campo | Conteúdo |
|-------|----------|
| Atual | Área `leva_traz` inclusa nos planos completos; desligada no Vet Solo |
| Esperado | Módulo operacional independente, contratável (ex.: R$ 19,90 no Solo) |
| Arquivos | `hubEntitlements` (`planArea`), `routes/index.ts`, `useHubEntitlements`, docs pickup |
| Risco | Clientes Essencial+ “perdem” Inclusão automática se virar SKU pago; ou Solo não consegue comprar só LT |
| Dependências | Novo slug de módulo ou promoção de área → módulo; matriz de planos |
| Prioridade | Alta |

### D4 — Catálogo de Extensões e matriz Incluso/Pago

| Campo | Conteúdo |
|-------|----------|
| Atual | Sem catálogo; Fiscal `addon_ready` sem checkout; comparação FE menciona BI só como nota |
| Esperado | Extensões nomeadas + matriz da seção 6 |
| Arquivos | fiscal `commercial.ts`, `hubPlanCompare.ts`, ausência de seeds |
| Risco | Prometer “incluso” sem custo/fornecedor; vazar POC como produto |
| Dependências | Precificação, franquias, feature flags, billing |
| Prioridade | Média (estratégia); alta antes de go-live de cada Extensão |

### D5 — Enterprise

| Campo | Conteúdo |
|-------|----------|
| Atual | Inexistente no catálogo |
| Esperado | Plano sob consulta |
| Arquivos | `LAUNCH_PAID_CATALOG`, UI planos |
| Risco | Baixo até haver pipeline enterprise |
| Dependências | Processo comercial + overrides admin |
| Prioridade | Baixa |

### D6 — Docs “adicionais = módulos” vs matriz de lançamento

| Campo | Conteúdo |
|-------|----------|
| Atual | `HUB_PLATFORM_SUBSCRIPTION_PLAN.md` descreve módulos como adicionais, mas não vende avulso |
| Esperado | Este documento como visão consolidada; histórico preservado |
| Arquivos | `HUB_PLATFORM_SUBSCRIPTION_PLAN.md` |
| Risco | Times implementarem a matriz antiga |
| Dependências | Comunicação interna |
| Prioridade | Alta (documental — mitigada por este arquivo) |

### D7 — Entitlements roadmap vs seed Hub

| Campo | Conteúdo |
|-------|----------|
| Atual | `PERMISSIONS_ROADMAP` lista crm/bi/marketplace/vet_match |
| Esperado | Separar entitlements multi-produto de módulos Hub; Extensões Visão/Fideliza não são automaticamente `module.bi`/`crm` |
| Arquivos | `PERMISSIONS_ROADMAP.md`, `hub_platform_modules` |
| Risco | Colisão de conceitos |
| Dependências | Modelo de catálogo unificado |
| Prioridade | Média |

### D8 — Proteção de margem / Recebe / consumo

| Campo | Conteúdo |
|-------|----------|
| Atual | Billing = preço do plano (+ override) |
| Esperado | Extensões caras sempre pagas; franquias e excedentes |
| Arquivos | subscription service, fiscal commercial shapes |
| Risco | Margem negativa se “incluso” em Expansão/Rede |
| Dependências | Custos de fornecedores |
| Prioridade | Alta antes de incluir qualquer Extensão em plano |

### D9 — Catálogo triplicado e `plan_config` subutilizado

| Campo | Conteúdo |
|-------|----------|
| Atual | DB + BE + FE; `locked_modules` / `unit_label` pouco usados no enforcement |
| Esperado | Catálogo centralizado; config do plano efetiva |
| Arquivos | `hubPlanDefaults.ts`, `hubLaunchPlans.ts`, migration `140` |
| Risco | Drift de preço/limite entre ambientes |
| Dependências | Refator de catálogo (roadmap) |
| Prioridade | Média |

---

## 15. Decisões pendentes (`TBD` / `PROPOSED`)

- Preços definitivos dos módulos adicionais do Solo (`PROPOSED` acima).
- Precificação de todas as Extensões.
- Franquias e excedentes por Extensão.
- Política de recomendação/upgrade quando Solo + módulos ≥ Essencial.
- Inclusão (ou não) de módulos futuros nos planos “todos os módulos”.
- Nome comercial definitivo do módulo de varejo.
- Capacidade adicional: elegibilidade, preços, máximos, rigidez.
- Descontos progressivos de Extensões (`PROPOSED`).
- Cobertura de Extensão/módulo por unidade.
- Versionamento de catálogo e migração de assinaturas `vet_solo` / `solo`.
- Matriz entitlement × papel para Extensões (além do Fiscal).
- Data/condições de `HUB_SUBSCRIPTION_MODE=catalog` em produção.

---

## 16. Roadmap técnico preliminar

**Indicativo apenas — não iniciar implementação neste documento.**

1. **Catálogo centralizado** de planos, módulos e Extensões (uma fonte; FE/BE consomem).
2. **Modelo de entitlements** versionado (plano + módulos + Extensões + capacidade + franquias + vigência).
3. **Promoção de Leva e Traz** a módulo SKU (ou decisão explícita de manter área com precificação própria).
4. **Composição Solo** (módulo principal + add-ons) com checkout e enforcement.
5. **Compatibilidade legada** (`vet_solo`, Essencial `solo`, beta/Fundador) com mapeamento sem quebra.
6. **Ciclo de vida** contratação/cancelamento/upgrade/downgrade com preservação de dados.
7. **Billing** multi-linha (plano + módulos + Extensões + capacidade + consumo).
8. **Controle de consumo** (contadores, alertas, soft/hard limits) — reutilizar shapes fiscais como referência.
9. **Integração RBAC** documentada por Extensão/módulo.
10. **UI de gerenciamento** da assinatura (transparência do que está incluso vs pago).
11. **Auditoria, testes multi-tenant e segurança** das checagens comerciais no backend.
12. **Enterprise e benefícios Fundador** como camadas de override, não forks de código.

---

## Referências cruzadas

| Documento | Relação |
|-----------|---------|
| [`HUB_PLATFORM_SUBSCRIPTION_PLAN.md`](./HUB_PLATFORM_SUBSCRIPTION_PLAN.md) | Plano de implementação histórico Beta/catálogo; matriz de lançamento antiga |
| [`HUB_FOUNDER_BILLING_RUNBOOK.md`](./HUB_FOUNDER_BILLING_RUNBOOK.md) | Operação Parceiros Fundadores e soft-lock |
| [`PRODUCT_BOUNDARIES.md`](./PRODUCT_BOUNDARIES.md) | Billing base / entitlements no domínio platform |
| [`PERMISSIONS_ROADMAP.md`](./PERMISSIONS_ROADMAP.md) | RBAC e lista de `module.*` |
| [`HUB_FINANCIAL_MODEL.md`](./HUB_FINANCIAL_MODEL.md) | Financeiro da clínica (não SaaS) |
| [`ADR_HUB_FISCAL_FUNDACAO.md`](./ADR_HUB_FISCAL_FUNDACAO.md) | Fiscal como add-on (ADR-F06) |
| [`HUB_COMMUNICATION_WHATSAPP_PLAN.md`](./HUB_COMMUNICATION_WHATSAPP_PLAN.md) | Comunica — fase sem custo |
| [`HUB_VOICE_POC_HANDOFF.md`](./HUB_VOICE_POC_HANDOFF.md) | POC a incorporar comercialmente em Conecta |
| [`HUB_GROOMING_OPERATIONAL_PLAN.md`](./HUB_GROOMING_OPERATIONAL_PLAN.md) | Escopo Banho e Tosa |
| [`HUB_BOARDING_OPERATIONAL_PLAN.md`](./HUB_BOARDING_OPERATIONAL_PLAN.md) | Escopo Hotel & Creche |
| [`HUB_PICKUP_DELIVERY_OPERATIONAL_PLAN.md`](./HUB_PICKUP_DELIVERY_OPERATIONAL_PLAN.md) | Escopo Leva e Traz |
