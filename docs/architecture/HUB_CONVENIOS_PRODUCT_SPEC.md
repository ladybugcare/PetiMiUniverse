# Especificação de produto — Gestão de convênios veterinários

Fonte de verdade de produto e experiência. Decisões: [HUB_CONVENIOS_DECISIONS.md](./HUB_CONVENIOS_DECISIONS.md). Arquitetura: [HUB_CONVENIOS_ARCHITECTURE.md](./HUB_CONVENIOS_ARCHITECTURE.md).

**Status:** Fase 0 encerrada e aprovada. Esta especificação permanece a fonte de produto. A Fase 1A corrigiu localmente só a identidade operacional da execução (D03). A Fase 1A.3 estabilizou a sync histórica ambígua, a preservação de IDs da agenda na mesma forma e a concorrência da comanda. Fases 1B, 1C e 2–8 continuam não autorizadas.

---

## 1. Objetivos

Permitir que clínicas, hospitais e profissionais autônomos gerenciem convênios veterinários de forma manual, com várias operadoras, com ou sem coparticipação, sem integração direta.

A clínica que só atende particular não ganha campo, etapa ou atrito novo.

## 2. Escopo

**Dentro (manual, D06):**

- Cadastro de operadoras e planos
- Vínculo opcional do plano com o pet
- Tabelas negociadas versionadas
- Importação PDF, Excel e CSV
- Vínculo de procedimentos com serviços
- Coparticipação manual e editável
- Previsão de repasse configurável e editável
- Atendimento misto na mesma comanda
- Recebíveis da operadora no ledger existente
- Conciliação manual, faturamento e nota externa
- Comanda pública restrita ao tutor

**Fora:**

- Integração direta com operadora
- Consulta automática de elegibilidade ou coparticipação
- Autorização eletrônica
- Sincronização automática de tabelas
- Conciliação automática de repasses
- Add-on comercial do escopo manual
- Emissão fiscal integrada
- Ciclo de pagamento de comissão ao profissional
- Uso de procedimento sem serviço do Hub no atendimento (D01)

## 3. Regras de produto

1. Serviço = identidade operacional. Procedimento = identidade comercial da operadora. Parcela = responsabilidade financeira.
2. Procedimento sem vínculo fica na tabela, fora da operação.
3. Disponibilidade particular é reversível e independente do preço (D02).
4. Plano do pet só sugere modalidade. Não confirma cobertura, elegibilidade nem autorização.
5. Cada procedimento da comanda pode ter modalidade diferente. Um atendimento, uma comanda.
6. Coparticipação não precisa estar pré-cadastrada por plano. Valor manual no atendimento; padrão editável quando existir.
7. Convênio sem coparticipação não mostra campos de coparticipação.
8. Coparticipação arrecadada pela operadora não gera receita nem pagamento da clínica.
9. Não gerar recebível de valor zero para o tutor.
10. Recusa da operadora não transfere saldo ao tutor.
11. Nota fiscal não baixa recebível (D07).
12. Atualizar tabela não altera atendimento histórico.
13. Importar valor negociado não altera preço particular.

### Coparticipação (conceitual, não atribuída à Petlove)

| Regra | Tutor paga à clínica | Operadora deve | Receita da clínica |
|-------|----------------------|----------------|--------------------|
| A — inclusa no negociado | coparticipação | negociado − coparticipação | negociado |
| B — adicional ao repasse | coparticipação | valor de tabela/repasse | soma |
| C — operadora arrecada | 0 | conforme contrato | só o devido pela operadora |
| D — sem coparticipação | 0 | integral devido à clínica | esse valor |

**[Pendente]** E01: qual regra vale para a Petlove.

## 4. Fluxos

### Configuração

1. Clínica com módulo Clínico cadastra convênio em Configurações.
2. Importa ou cadastra a tabela.
3. Revisa prévia, confirma vínculos, cria serviços em lote se quiser.
4. Procedimentos não configurados permanecem inativos na operação.
5. Ativa o que já estiver vinculado.

### Pet

Cadastrar operadora, plano, carteirinha, vigência e observações. Reusar microchip, espécie, porte, CPF do tutor e vínculo pet–tutor. Manter histórico. Atendimento anterior não muda se o plano mudar.

### Agenda e atendimento

Modalidade padrão sugerida pelo pet, editável. Exceção por procedimento. Se houver um procedimento ativo daquele serviço no convênio, sugerir. Se houver vários, o usuário escolhe. Congelar snapshot na confirmação da linha; recongelar no faturamento só se ainda não faturado.

### Comanda e caixa

Visão interna: comercial, tutor, operadora. Caixa e Recebe cobram só o tutor. Encerrar atendimento e caixa não espera o repasse.

### Repasse

Financeiro lista recebíveis da operadora, agrupa para faturamento, registra NF externa, baixa individual ou em lote, trata divergência, contestação e perda. Recusa não vira dívida do tutor.

## 5. Experiência

Sem novo módulo principal no menu.

| Área | Conteúdo | Padrão atual |
|------|----------|--------------|
| Configurações → Convênios | Operadoras, planos, tabelas, importação, vínculos, regras, repasse, faturamento | Catálogo de Configurações, categoria Clínica |
| Serviços | Particular on/off, preço particular, convênios e procedimentos | Formulário atual + disclosure |
| Pet | Plano, carteirinha, vigência, histórico | Ficha do pet |
| Agenda / atendimento | Modalidade, convênio, procedimento, coparticipação, previsão | Campos só se houver convênio ativo |
| Comanda interna | Comercial, parcelas, saldos | Ficha atual da comanda |
| Comanda pública | Só o tutor | Allow-list da API pública |
| Financeiro → Repasses | Recebíveis, NF, baixas, divergências | Área Financeiro |

Progressive disclosure: clínica sem convênio cadastrado não vê modalidade, coparticipação nem repasse.

Padrões atuais a reutilizar: catálogo de Configurações (`packages/hub-ui/src/pages/configuracoes/`), formulário de Serviços, ficha do pet, agenda, atendimento clínico, ficha da comanda e área Financeiro. Campos de convênio entram por disclosure, sem nova rota principal. A clínica particular continua no fluxo de hoje.

Importação: prévia obrigatória; sugestão nunca confirma sozinha; lote permitido; “configurar depois” permitido.

## 6. Modelo comercial

**[Produto]** D06. Gestão manual no módulo Clínico. Sem add-on. Sem mudança de plano nesta fase.

Acesso futuro: entitlement `clinic` + permissões de catálogo e financeiro. Perda do módulo: operação nova de convênio some; histórico clínico e títulos já gerados continuam acessíveis a quem tem permissão financeira (T09).

## 7. Fora de escopo desta frente

Ver seção 2. Também ficam de fora: correção de buckets clínicos públicos (risco separado, D08) e qualquer publicação sem autorização.
