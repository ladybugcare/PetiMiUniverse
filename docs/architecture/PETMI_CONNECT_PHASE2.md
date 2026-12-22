# PetMi Connect — Fase 2

Implementação da Fase 2. Tools clínicas nascem desligadas (`PETMI_MCP_CLINICAL_ENABLED` diferente de `true`). Homologação somente em staging, com pacientes fictícios. Não usar prontuário real no ChatGPT até parecer LGPD/OpenAI.

## Flags

| Env | Default | Efeito |
|-----|---------|--------|
| `PETMI_MCP_ENABLED` | off | Kill switch do MCP |
| `PETMI_MCP_CLINICAL_ENABLED` | off | Catálogo clínico e escopos clínicos |
| `PETMI_CLINICAL_REVISION_ENFORCE` | on | PATCH clínico sem `expected_revision` falha fechado |
| `PETMI_MCP_CLINICAL_HUB_APPROVAL` | off | Fallback: volta a exigir aprovação autenticada no Hub antes do `confirm_save` clínico |
| `PETMI_MCP_GROOMING_HUB_APPROVAL` | off | Fallback: volta a exigir aprovação autenticada no Hub antes de marcar banho/tosa como pronto |
| `PETMI_MCP_UI_ENABLED` | off | Metadados de UI no `get_draft` |
| `PETMI_ALEXA_ENFORCE_RBAC` | on | `checkPermission` no actor da Alexa. `false` só para emergência |
| `PETMI_OAUTH_REDIRECT_ALLOWLIST` | ChatGPT + localhost | Prefixos aceitos de `redirect_uri` |

## Segurança

- Access token exige `iss` e `aud` iguais aos emitidos.
- Escopo vazio nega a tool.
- Encounter de outra clínica, outra unidade ou `unit_id` nulo não entra no assistente.
- Idempotência: header `Idempotency-Key` ou hash de conexão + tool + argumentos + janela. O id JSON-RPC não é a chave.
- `auth.whoami` identifica a conta OAuth da credencial: e-mail, estabelecimento, unidade, permissões e ambiente. Não aceita seletor de conta.
- `grooming.mark_ready` no MCP ignora `confirmed` do modelo. A primeira chamada só prepara. A gravação acontece depois da confirmação na conversa, com `confirmation_id`. Recusa: `grooming.cancel_mark_ready`. A Alexa continua no ConfirmIntent.
- `grooming.finish_bath_hint` só lê o estágio. Não marca pronto.

### Mudança: aprovação externa → confirmação no ChatGPT

Antes, gravar o rascunho clínico exigia link externo, novo login no Hub e revisão de JSON em `/oauth/confirm-ui`.

Agora, **somente** a atualização de atendimento clínico em andamento pode ser confirmada na conversa do ChatGPT:

1. `clinical.patch_draft` altera só `hub_assistant_clinical_drafts`. Não grava `hub_encounters`.
2. `clinical.prepare_save` congela operações, revisão, hash, validade (5 min) e uso único. Devolve um resumo em português.
3. O profissional confirma na conversa.
4. `clinical.confirm_save` aceita só `confirmation_id` e `draft_id` e grava pelo `writeClinicalEncounter`, com `source=chatgpt`.

O payload apresentado não pode ser reenviado nem alterado na confirmação. Campo omitido não apaga informação existente. `append` complementa; `replace` corrige.

A confirmação no ChatGPT vale para atualizar atendimento clínico em andamento, incluir itens pendentes de receita, solicitação de exame ou encaminhamento nesse atendimento, marcar banho/tosa como pronto, lançar adicional ou pedir serviço à recepção e, na internação já ativa, registrar evento ou dose do plano. **Não** vale para internar, dar alta, finalizar, reabrir, emitir PDF ou link validável, enviar documento ao tutor nem excluir registro.

`clinical.list_solicitations` lê a receita, os exames e os encaminhamentos do atendimento aberto. `clinical.add_prescription_items`, `clinical.add_exam_requests` e `clinical.add_referral` congelam o conteúdo e só gravam depois da confirmação na conversa. Os itens usam as mesmas tabelas do Hub e ficam pendentes de emissão. O assistente não altera receita já emitida. Solicitação de exame não gera cobrança; `lab_kind: external` é a guia para laboratório externo. A emissão do PDF e do link continua com o veterinário no Hub. Recusa: `clinical.cancel_prescription_items`, `clinical.cancel_exam_requests` ou `clinical.cancel_referral`. O atendimento aberto no Hub consulta essas solicitações a cada 4 s e atualiza as listas sem apagar o que estiver sendo digitado nos formulários.

A fila de banho e tosa devolve pet, estágio, horário e serviço. `grooming.get_attendance` mostra checklist e, conforme a permissão, adicionais para lançar ou serviços para pedir à recepção. `grooming.set_checklist_item` só marca item existente. `grooming.add_extra` congela pet, sessão, serviço, tipo e modo; a gravação espera a confirmação na conversa. Quem tem `hub.appointments.write` lança na comanda. Quem só opera a fila pede o serviço à recepção, como no Hub. Recusa: `grooming.cancel_add_extra`.

`clinical.list_active_encounters` lista os atendimentos clínicos abertos da unidade da conexão, com status Aguardando ou Em atendimento: nome do pet e do tutor, horário de início e veterinário responsável. É somente leitura, exige `hub.clinic.read` e não abre contexto. O identificador do atendimento não entra na resposta.

`clinical.list_hospitalizations` lista só internações ativas da unidade: pet, leito, motivo e desde quando. `clinical.get_hospitalization` lê a ficha desse internado: eventos recentes, plano vigente, doses de hoje e o catálogo de registro. `clinical.record_hospitalization_event` e `clinical.complete_hospitalization_dose` congelam o registro e só gravam depois da confirmação na conversa. Medicação do plano não entra como evento avulso. Administrar dose usa o mesmo fluxo do Hub, inclusive a cobrança prevista da medicação do plano. A ficha aberta no Hub consulta eventos e doses a cada 4 s e mostra “Atualizado pelo assistente” quando o registro veio do ChatGPT. Não interna, não dá alta e não prescreve. Ficam atrás da mesma flag clínica.

Marcar pronto: `grooming.mark_ready` congela pet e sessão, com validade de 5 min e uso único. O profissional confirma na conversa. A segunda chamada exige o mesmo `pet_name` e o `confirmation_id`. Se o estágio ou a sessão mudou, nada é gravado.

### O que o cliente MCP garante de fato

A documentação da OpenAI pede `destructiveHint` e diz que annotations ajudam o ChatGPT a escolher confirmação. Também diz, de forma explícita, que annotations **não substituem** autorização, validação ou confirmação no servidor.

O servidor PetMi **não recebe** prova criptográfica de que o humano clicou em confirmar no ChatGPT. Uma chamada de `clinical.confirm_save` **não** é prova inequívoca de aprovação humana. O modelo pode chamar a tool se o cliente não mostrar o diálogo, ou se o usuário tiver autorizado tools automaticamente.

Mitigações que o servidor aplica mesmo assim:

- OAuth, membership, unidade, RBAC e atendimento aberto
- payload congelado, hash, expiração e uso único
- `expected_revision` e idempotência
- auditoria com origem `chatgpt`
- confirmação restrita a atendimento `waiting` / `in_progress`

Se o cliente não oferecer confirmação adequada, ligar `PETMI_MCP_CLINICAL_HUB_APPROVAL=true` ou `PETMI_MCP_GROOMING_HUB_APPROVAL=true`. O fallback reusa a aprovação autenticada já existente em `/oauth/confirm-ui`, agora com resumo legível. Não há tela nova no Hub.

## Persistência clínica

`hub_encounters` é a fonte única do atendimento. Hub e MCP gravam pelo mesmo `writeClinicalEncounter`, com `clinical_revision`. `hub_assistant_clinical_drafts` é só buffer conversacional.

Conflito devolve 409 e preserva o texto local no Hub e o rascunho no servidor.

Operações: `append`, `replace`, `clear`, `add`, `remove`.

O assistente só grava campos do formulário do Hub. `open_context` e `get_draft` devolvem `field_catalog`. Rótulo e alias são convertidos para a chave canônica: “Sociável / tranquilo” vira `anamnesis.behavior_today` com `sociavel`; dor “leve” vira `mild`. Chip de lista usa `add`/`remove`. Campo inventado é recusado. Se um prontuário antigo ainda tiver chave que a tela não lê, o Hub mostra o conteúdo para o profissional copiar.

O Hub aberto consulta a revisão a cada 4 s e ao voltar o foco. Realtime do Supabase não foi ligado: no preprod, `hub_encounters` está fora da publication `supabase_realtime`, sem RLS e sem policies. Publicar a tabela sem RLS vazaria alteração clínica. Sem alteração local pendente, o formulário atualiza sozinho e mostra “Atualizado pelo assistente”. Com digitação não salva, o conflito preserva o texto local. Finalizar envia `expected_revision` e recusa formulário desatualizado.

Inventário de `veterinarian_notes` gravado em `anamnesis.behavior`: `backend/scripts/inventory-mcp-behavior-notes.sql`. Sem correção automática.

## Clínica conversacional

Não existe último paciente da conexão. Toda tool de rascunho exige `context_id` ou `draft_id`. `open_context` e `get_active_encounter` não entram no replay de idempotência: reabrir o mesmo atendimento precisa gerar contexto novo, com a revisão atual.

Fluxo: `auth.whoami` → `open_context` → `patch_draft` → `prepare_save` → confirmação na conversa → `confirm_save`. Recusa: `cancel_save`.

As tools antigas `clinical.prepare_anamnesis_draft` e `clinical.confirm_save_anamnesis` ficam ocultas e recusam execução.

O MCP não finaliza, não reabre, não emite PDF ou link validável e não exclui registro. Pode incluir itens pendentes de receita, solicitação de exame e encaminhamento no atendimento aberto, depois da confirmação na conversa.

## Migrations

- `220_petmi_connect_phase2_security.sql`
- `221_hub_encounters_clinical_revision.sql`
- `222_hub_assistant_clinical_drafts.sql`

Aplicar no ambiente antes de ligar a flag clínica. Hub e API sobem juntos no cutover de revisão.

## Homologação

Smoke ChatGPT só com dados fictícios, depois de SHA estável em staging. Esta fatia não faz deploy em produção.

Cenários obrigatórios: atualizar atendimento aberto; complementar anamnese em várias interações; corrigir informação; edição simultânea Hub/ChatGPT; formulário aberto sem alteração local; finalizar com revisão velha; repetir confirmação; rascunho expirado; atendimento finalizado; outra clínica/unidade; duas conversas com pacientes diferentes; payload alterado depois da preparação; conexão OAuth revogada; cancelar confirmação; gravar sem confirmação.
