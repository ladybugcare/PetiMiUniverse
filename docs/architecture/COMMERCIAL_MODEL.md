# Modelo comercial PetMi Hub (SaaS)

Documento canônico das decisões comerciais aprovadas para assinatura da plataforma.
Distinto do faturamento ao tutor ([HUB_FINANCIAL_MODEL.md](./HUB_FINANCIAL_MODEL.md)) e do add-on Petmi Recebe ([ADR_HUB_RECEBE_INFINITEPAY.md](./ADR_HUB_RECEBE_INFINITEPAY.md)).

**Estado de implementação:** MVP mensal — cobrança de plano base + trial convencional + propostas/negociação personalizada; Programa Fundadores **encerrado** para novos (legado).
**Fora do MVP de cobrança:** módulos add-on pagos, capacidade adicional, extensões, proporcionalidade mid-cycle, consumo, anualidade.

Referências técnicas: [HUB_PLATFORM_SUBSCRIPTION_PLAN.md](./HUB_PLATFORM_SUBSCRIPTION_PLAN.md), [HUB_FOUNDER_BILLING_RUNBOOK.md](./HUB_FOUNDER_BILLING_RUNBOOK.md), [HUB_PLATFORM_BILLING_PHASE1B_INVARIANTS.md](./HUB_PLATFORM_BILLING_PHASE1B_INVARIANTS.md).

---

## 1. Planos base (mensal)

| Nome comercial | Slug técnico | Mensalidade | Unidades | Usuários | Módulos operacionais inclusos |
|----------------|--------------|-------------|----------|----------|-------------------------------|
| Solo | `vet_solo` | R$ 69,00 | 1 | 2 (catálogo legado; capacidade comercial ver §3) | **1 à escolha** + Core |
| Essencial | `solo` | R$ 149,00 | 1 | 5 | Quatro módulos operacionais + Core |
| Expansão | `growth` | R$ 297,00 | 3 | 20 | Quatro módulos + Core |
| Rede | `network` | R$ 497,00 | 10 | 50 | Quatro módulos + Core |
| Enterprise | (negociado) | Personalizado | Negociado | Negociado | Negociado |

- Core (`hub_core`) está incluso em todos os planos pagos.
- Slug `solo` permanece Essencial (sem rename destrutivo). Display “Solo” mapeia para `vet_solo`.
- Plano legado `beta` / flag Fundador: ver §6 — **não** é SKU de catálogo público.

### Solo — módulo incluso

Na mensalidade de R$ 69 o estabelecimento escolhe **um** módulo operacional incluso.
Módulos adicionais além do incluso são add-on (preço em §2); **cobrança de add-on fora do MVP**.

---

## 2. Módulos operacionais (add-on)

| Módulo | Preço mensal (add-on) | Notas |
|--------|----------------------|--------|
| Clínica Veterinária | R$ 39,90 | |
| Banho e Tosa | R$ 39,90 | |
| Hotel & Creche | R$ 39,90 | |
| Leva e Traz | R$ 19,90 | |

Disponíveis como inclusão no Solo (1 incluso) ou como expansão futura de composição.
**MVP:** checkout Solo grava o módulo primário escolhido; não cobra módulos extras.

---

## 3. Ampliação de capacidade

| Item | Preço | Disponibilidade |
|------|-------|-----------------|
| Usuário adicional | R$ 14,90/mês | Todos os planos |
| Unidade adicional | R$ 59,90/mês | Somente Expansão e Rede |
| Enterprise | Condições personalizadas | Negociação |

- Recomendar upgrade de plano quando financeiramente vantajoso frente a vários adicionais.
- **Sem migração automática** de plano.
- **Cobrança de capacidade adicional:** fora do MVP.

---

## 4. Extensões (matriz futura — não liberadas)

Nenhuma extensão está liberada comercialmente neste momento.

Matriz futura (não anunciar / não disponibilizar até homologação):

| Extensão | Status comercial |
|----------|------------------|
| Petmi Recebe | Piloto controlado Família Matilha + InfinitePay — **não** ampliar automaticamente, inclusive para Fundadores |
| Fiscal / outras | Pendente de homologação e precificação |

Precificação de extensões, franquias, consumo, armazenamento adicional, descontos progressivos e planos anuais: **pendente**.

---

## 5. Trial

- **30 dias** gratuitos, **sem cartão obrigatório**.
- Experiência **equivalente ao Essencial**: quatro módulos operacionais, Core completo, 5 usuários, 1 unidade.
- Sem extensões pagas.
- **Um trial** por estabelecimento elegível.
- Prorrogação administrativa permitida, **com auditoria**.
- **Contratação antecipada** permitida: o cliente pode aceitar/contratar plano durante o trial; a **cobrança só inicia após o término do trial** e mediante **autorização financeira**. Sem conversão automática.
- Após expiração: preservar histórico, continuidade operacional e possibilidade de contratação.

---

## 6. Parceiros Fundadores (legado)

### Decisão comercial

- O **Programa Parceiros Fundadores está encerrado** para novos participantes.
- Novos clientes: **trial convencional de 30 dias** (§5) e, em seguida, o modelo comercial aprovado (catálogo / proposta personalizada).
- **Não** há fluxo público de ingresso, convite, campanha ou gestão complexa do programa.
- Configuração administrativa simples no cadastro comercial do estabelecimento (Admin PetMi).

### Identidade persistente

- Fundadores são um **grupo legado** com marca persistente no estabelecimento:
  - `access_grant_conditions.founder_program_member = true`
  - Independente de `is_beta`, trial, status financeiro e `access_grant_origin` vigente.
- A marca permanece durante **todo o ciclo de vida** da assinatura (incluindo paga).
- Separar explicitamente:
  - **Participação no programa** (`founder_program_member`)
  - **Gratuidade** (`is_beta` / `beta_free_until` / concessão admin)
  - **Acesso beta** (limites/ilimitado histórico)
  - **Condições contratuais** (snapshot, proposta, override de preço)

### Gratuidade e avisos

- Permitir data de encerramento da gratuidade (`beta_free_until`) ou mantê-la **sem prazo definido** (`null`).
- Prorrogação administrativa **auditada**.
- Avisos ao estabelecimento com **30, 15 e 7 dias** de antecedência do fim da gratuidade.
- **Não** gerar cobrança automática ao encerrar a gratuidade.
- Preservar histórico, continuidade operacional e possibilidade de contratação após expiração.

### Negociação fora do programa

- Propostas comerciais personalizadas e benefícios por item (plano, módulos, extensões, capacidade) permanecem disponíveis para **qualquer** negociação — não exclusivas do Programa Fundadores.
- Exigir aceite das condições e autorização financeira correspondente.
- Não eliminar benefícios automaticamente em upgrades; não estendê-los a novos itens sem previsão no acordo.

### UX

- Exibir identificação de Fundador no **Admin PetMi** e no **Hub**, inclusive em assinaturas pagas.

### Capacidade (enforcement)

- Contagem canônica: assentos **ativos + reservas** (convites pendentes e staff com Hub habilitado sem membership).
- Deduplicação por pessoa (e-mail / chave estável); concorrência atômica (RPC + advisory lock).
- Bloquear novas concessões/convites/aceites/reativações quando no teto; **não** desativar automaticamente usuários nem profissionais sem Hub.
- Estabelecimentos acima da capacidade: preservar acessos atuais; só bloquear novas concessões.
- Limite de unidades com o mesmo princípio (sem remoção automática).
- Cobrança de capacidade adicional: fora do MVP (§3).

---

## 7. Políticas de acesso e cobrança

| Situação | Acesso | Observação |
|----------|--------|------------|
| Trial / active / pago em dia | full | |
| `past_due` dentro da graça (7 dias) | **full** | Banner de renovação; não soft_lock |
| Pós-graça / suspended / canceled (após período pago) | continuity / read_history | Concluir operações em andamento; sem novas ops independentes |
| `pending_payment` sem período pago prévio | soft_lock | Checkout sem 1ª cobrança |

- Cancelamento: acesso full até o fim do período já pago; depois continuidade.
- Chargeback / estorno: registrar outcome; **sem** auto-suspensão comercial nesta fase.
- Agendamentos futuros sob continuidade: consulta, cancelamento e comunicação; sem iniciar atendimento novo como operação independente.

### Alterações contratuais (política; motor de proporcionalidade fora do MVP)

- **Upgrades** e inclusão de módulos/capacidade: entram em vigor após confirmação do pagamento da diferença proporcional ao ciclo restante.
- **Downgrades** e remoção de adicionais: entram em vigor na **próxima renovação**; sem cobrança futura pelos itens removidos.
- Calcular proporcionalidade pelo ciclo efetivo; apresentar valores, condições e impactos **antes** do aceite.
- Preservar histórico, continuidade operacional e condições negociadas; validar adequação aos novos limites antes de efetivar reduções.

---

## 8. Categorias comerciais (resumo)

1. **Planos** — SKUs base (§1).
2. **Módulos** — operacionais inclusos ou add-on (§2).
3. **Extensões** — matriz futura, zero liberadas (§4).
4. **Capacidade** — usuários/unidades adicionais (§3).
5. **Consumo** — precificação pendente.

---

## 9. Políticas / preços ainda não definidos

Não inventar nesta doc:

- Precificação final de extensões, franquias, consumo e armazenamento adicional.
- Descontos progressivos e planos anuais.
- Motor de cobrança proporcional mid-cycle (política aprovada; implementação posterior).
- Retenção de dados pós-cancelamento definitivo.
- Implantação / onboarding pago.

---

## 10. Restrições de go-live

- `HUB_SUBSCRIPTION_MODE=beta_only` até decisão explícita de catálogo.
- `HUB_CONTINUITY_ENFORCE` off por default até homologação.
- Sem push/merge/prod nesta fatia de desenvolvimento.
- Recebe: não ampliar além do piloto Matilha.
