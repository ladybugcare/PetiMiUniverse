# PetMi Hub — Gestão de convênios veterinários

Índice da documentação de convênios. Cada assunto tem uma fonte de verdade; os demais documentos só referenciam.

| Documento | Fonte de verdade |
|-----------|------------------|
| [HUB_CONVENIOS_DECISIONS.md](./HUB_CONVENIOS_DECISIONS.md) | Decisões D01–D08, alternativas descartadas, pendências técnicas e externas |
| [HUB_CONVENIOS_PRODUCT_SPEC.md](./HUB_CONVENIOS_PRODUCT_SPEC.md) | Objetivos, escopo, regras de produto, fluxos e experiência |
| [HUB_CONVENIOS_ARCHITECTURE.md](./HUB_CONVENIOS_ARCHITECTURE.md) | Arquitetura atual e proposta, modelo preliminar, contratos e segurança |
| [HUB_CONVENIOS_FINANCIAL_INVARIANTS.md](./HUB_CONVENIOS_FINANCIAL_INVARIANTS.md) | Invariantes, fórmulas canônicas, cobertura, comanda pública e Recebe |
| [HUB_CONVENIOS_ROADMAP.md](./HUB_CONVENIOS_ROADMAP.md) | Fases, gates, branches, rollout e rollback |
| [HUB_CONVENIOS_TEST_MATRIX.md](./HUB_CONVENIOS_TEST_MATRIX.md) | Matriz de testes e critérios GO/NO-GO |
| [HUB_CONVENIOS_AUDIT_EVIDENCE.md](./HUB_CONVENIOS_AUDIT_EVIDENCE.md) | Evidências históricas das auditorias inicial e complementar |

## Estado

- **Fase 0:** encerrada e aprovada em 23/12/2026. Gate G0: GO documental.
- **Fase 1A:** implementação local em `fix/hub-operational-service-dedupe`. Fase 1A.3 fechou riscos residuais. Fase 1A.4 foi autorizada, mas a integração/deploy em staging foi **interrompida**: a API publicada em staging serve `ea510025` (`origin/main`), enquanto `origin/staging` está em `efa3bdab`. Gate G1A: homologação **não** concluída.
- **Fases 1B, 1C e 2–8:** não iniciadas e não autorizadas.
- **Publicação / push / deploy:** não autorizados.
- **Gates fiscais:** permanecem fechados.
- **T03:** resolvida na Fase 1A (identidade pela linha de origem). **T01–T02, T04–T12 e E01–E06** permanecem abertas.

## Legenda

- **[Schema]** confirmado no schema
- **[Código]** confirmado no código
- **[Produto]** decisão de produto aprovada
- **[Proposta]** proposta técnica, ainda não implementada
- **[Inferência]** inferência técnica
- **[Pendente]** informação externa ainda não confirmada
