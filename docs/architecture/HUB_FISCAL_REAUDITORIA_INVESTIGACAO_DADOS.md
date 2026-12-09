# Hub Fiscal — Investigação de dados inconsistentes (preprod)

**Projeto:** Supabase PetMi Preprod `afstcbhcbrkvbihtjbww`  
**Data da coleta:** 2026-12-09  
**Método:** somente `SELECT` / `BEGIN READ ONLY`. **Nenhuma linha histórica foi alterada.**  
**Baseline da auditoria independente:** SHA `704da808` (NO-GO).  
**Decisão:** preservar evidências e documentos originais; correções de produto valem para gravações novas (migration 206 + API). Sem backfill automático.

## Inventário de documentos NFS-e (homologação)

| id (8) | legal_status | transmission_status | event_status | nº | Observação |
|--------|--------------|---------------------|--------------|----|------------|
| `6f0b0d28` | cancelled | succeeded | cancel_authorized | 199607 | XML autorizado/assinado presente; sem `event_xml` |
| `97ec2e05` | superseded | succeeded | substitute_authorized | 208208 | Substituído por `fde095db` |
| `e442529e` | prepared | queued | none | 208387 | Outbox `failed_permanent` (rejeição SEFIN) |
| `a3416776` | prepared | queued | none | 208415 | Outbox `failed_permanent` (E0058) |
| `fde095db` | authorized | succeeded | none | 208624 | Substitui `97ec2e05`; valor snapshot 1000 centavos |

Snapshots associados: 1000 / 1000 / 100 / 100 / 100 / 1000 centavos (seis snapshots; um ligado à obrigação órfã).

## Obrigações

| id (8) | status | docs | Nota |
|--------|--------|------|------|
| `af0eeba2` | snapshot_frozen | 1 | → `6f0b0d28` |
| `7bee8c0e` | snapshot_frozen | 1 | → `97ec2e05` |
| `ec5edbf9` | snapshot_frozen | **0** | **Órfã** — snapshot `e942e639` com 100 centavos, sem documento |
| `8dc4ab8a` | snapshot_frozen | 1 | → `e442529e` |
| `1dc1d98d` | snapshot_frozen | 1 | → `a3416776` |
| `bad2bf38` | snapshot_frozen | 1 | → `fde095db` |

`fiscal_obligation_coverages`: **0** linhas (legado pré-orquestrador).

## Outbox

Cinco jobs `transmit_document`. Três `succeeded` (`6f0b0d28`, `97ec2e05`, `fde095db`). Dois `failed_permanent` (`e442529e`, `a3416776`) com mensagem SEFIN; documentos permanecem `prepared`/`queued` no armazenamento bruto.

## Eventos e tentativas

- `fiscal_document_events`: **0**
- `fiscal_transmission_attempts`: **0**
- Artefatos: XML autorizado + assinado apenas nos três documentos com transmissão sucedida. Sem `event_xml` / DANFSe persistido.

## Perfis tributários

| perfil (8) | nome | `c_trib_nac` | `has_valid_tax_codes` | Decisão |
|------------|------|--------------|----------------------|---------|
| `d67142e0` | Banho e Tosa | `050801` (6) | true | OK formal |
| `c5166029` | Atendimentos e Procedimentos Veterinários | **`05938` (5 dígitos)** | **true** | **Não corrigir** — evidência do bug de validação legada; novas aprovações usam formato rígido (206) |

## Emitente

`d6896eca` (Ladybug Care): `tax_regime=unknown`, `crt` nulo, IM `3550308` (parece código de município / cMun `3513009`), IE `123456789012` (preenchimento de teste), `onboarding_status=homologation_ready`.

## Superfície de API (P0 grants) — pré-206

Funções fiscais com `EXECUTE` para `anon` e/ou `authenticated` (inclui triggers e RPCs):

- `hub_fiscal_outbox_lease`
- `hub_fiscal_outbox_complete`
- `hub_fiscal_reserve_identity_and_enqueue`
- (+ triggers `trg_fiscal_*` listados na coleta)

As três RPCs `SECURITY DEFINER` eram invocáveis pela chave pública PostgREST até a §16 da 206. Produção não possui funções fiscais.

## O que a 206 **não** faz nos dados

- Não atualiza `legal_status` dos docs `prepared` com outbox falho.
- Não apaga nem repara a obrigação `ec5edbf9`.
- Não altera `05938` / `has_valid_tax_codes`.
- Não altera IM/IE/regime do emitente.
- A view `fiscal_documents_overview` apenas **reinterpreta** (`display_status`, ex.: `rejected_unreconciled` quando prepared + outbox `failed_permanent`).

## Residuais para a reauditoria independente

1. Docs `e442529e` / `a3416776` no armazenamento bruto vs. status de exibição na UI.
2. Obrigação órfã `ec5edbf9`.
3. Perfil `05938` ainda aprovado no catálogo.
4. Emitente com regime `unknown` e IM/IE duvidosos.
5. Ausência histórica de eventos/coberturas (novos fluxos devem persistir).
