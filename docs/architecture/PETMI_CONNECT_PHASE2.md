# PetMi Connect — Fase 2

Implementação da Fase 2. Tools clínicas nascem desligadas (`PETMI_MCP_CLINICAL_ENABLED` diferente de `true`). Não usar prontuário real no ChatGPT até parecer LGPD/OpenAI.

## Flags

| Env | Default | Efeito |
|-----|---------|--------|
| `PETMI_MCP_ENABLED` | off | Kill switch do MCP |
| `PETMI_MCP_CLINICAL_ENABLED` | off | Catálogo clínico e escopos clínicos |
| `PETMI_CLINICAL_REVISION_ENFORCE` | on | PATCH clínico sem `expected_revision` falha fechado |
| `PETMI_MCP_UI_ENABLED` | off | Metadados de UI no `get_draft` |
| `PETMI_ALEXA_ENFORCE_RBAC` | on | `checkPermission` no actor da Alexa. `false` só para emergência |
| `PETMI_OAUTH_REDIRECT_ALLOWLIST` | ChatGPT + localhost | Prefixos aceitos de `redirect_uri` |

## Segurança

- Access token exige `iss` e `aud` iguais aos emitidos.
- Escopo vazio nega a tool.
- Encounter de outra clínica, outra unidade ou `unit_id` nulo não entra no assistente.
- Idempotência: header `Idempotency-Key` ou hash de conexão + tool + argumentos + janela. O id JSON-RPC não é a chave.
- Confirmação sensível exige aprovação autenticada em `/oauth/confirm-ui`. `confirmation_id` prova integridade, não o clique no ChatGPT.
- `grooming.mark_ready` no MCP ignora `confirmed` do modelo. A Alexa continua no ConfirmIntent.
- `grooming.finish_bath_hint` só lê o estágio. Não marca pronto.

## Persistência clínica

Hub e MCP gravam pelo mesmo serviço, com `clinical_revision`. Conflito devolve 409 e preserva o texto local no Hub e o rascunho no servidor.

Operações: `append`, `replace`, `clear`, `add`, `remove`.

Inventário de `veterinarian_notes` gravado em `anamnesis.behavior`: `backend/scripts/inventory-mcp-behavior-notes.sql`. Sem correção automática.

## Clínica conversacional

Não existe último paciente da conexão. Toda tool de rascunho exige `context_id` ou `draft_id`.

Fluxo: `open_context` → `patch_draft` → `prepare_save` → aprovação no PetMi → `confirm_save`.

As tools antigas `clinical.prepare_anamnesis_draft` e `clinical.confirm_save_anamnesis` ficam ocultas e recusam execução.

## Migrations

- `220_petmi_connect_phase2_security.sql`
- `221_hub_encounters_clinical_revision.sql`
- `222_hub_assistant_clinical_drafts.sql`

Aplicar no ambiente antes de ligar a flag clínica. Hub e API sobem juntos no cutover de revisão.

## Homologação

Smoke ChatGPT só com dados fictícios, depois de SHA estável em staging. Esta fatia não faz deploy.
