# PetMi Connect — discovery de publicação

Discovery paralelo. Não publica dado real e não bloqueia o clínico interno.

## PHI / HIPAA vs prontuário veterinário

Os termos de apps da OpenAI definem PHI pela regra HIPAA (45 CFR 160.103). Prontuário veterinário, em regra, não é PHI HIPAA. A guideline do diretório de apps é mais ampla e ainda trata dado de saúde como restrito. Até parecer, o conector permanece com dados fictícios.

## LGPD do tutor

Nome, contato e vínculo do tutor são dados pessoais. A clínica é controladora do prontuário; o uso do ChatGPT precisa de base legal, contrato e informação ao tutor antes de qualquer ambiente com registro real, público ou privado.

## Retenção e treino

Contas ChatGPT Business/Enterprise não treinam com dados de apps por padrão. Contas pessoais podem treinar se “Improve the model” estiver ligado. Não homologar clínica real em conta pessoal.

## OAuth público

O conector atual usa DCR mínimo, PKCE, refresh e revogação. Gaps para publicação:

- CIMD / client metadata document ainda não é a fonte de verdade do `client_id`
- `securitySchemes` do catálogo MCP
- `resource` e `aud` estáveis por ambiente
- redirect estável na allowlist
- conta demo sem MFA para review, se a OpenAI exigir

## Planos, mobile e voz

Writes de MCP customizado dependem de plano ChatGPT elegível e, na prática, do web. Atualizar atendimento aberto e marcar banho/tosa como pronto confirmam na conversa. O fallback autenticado no PetMi fica nas flags `PETMI_MCP_CLINICAL_HUB_APPROVAL` e `PETMI_MCP_GROOMING_HUB_APPROVAL`.

## Alexa

`PETMI_ALEXA_ENFORCE_RBAC` passa a ser obrigatório. Antes de distribuir, inventariar `ALEXA_VOICE_ALLOWLIST`: cada `actorUserId` precisa de membership ativa e `grooming.queue.read` / `grooming.queue.manage`. Dispositivo compartilhado usa principal restrito ao grooming da unidade, não um admin da clínica. Clínico não entra na Alexa.

## Dono do conector PetMi no ChatGPT

Durante a homologação em staging, o conector chamado PetMi pode continuar com a conta `abd.pedroso` como dona. O funcionamento do conector não depende de ele pertencer a uma conta da PetMi.

Há duas contas diferentes nesse fluxo:

- **Conta do ChatGPT que criou o conector.** Ela define quem administra a configuração do conector, como o nome e o endereço do servidor MCP. O PetMi não usa essa conta para decidir permissões.
- **Conta do PetMi usada na autorização.** Quando o conector é conectado, o login no PetMi define o usuário, a clínica, a unidade e as permissões.

Trocar o dono do conector no ChatGPT não muda o acesso aos dados do Hub. Cada pessoa que conectar o PetMi entra com a própria conta do PetMi.

A propriedade passa a importar se o plugin for publicado no diretório público do ChatGPT. A [documentação de revisão da OpenAI](https://developers.openai.com/plugins/deploy/app-review) exige verificação de identidade no painel da OpenAI Platform para o nome que aparecerá no diretório. Para publicar com o nome da empresa, é preciso a verificação empresarial. A verificação individual permite publicar com o nome da pessoa. O envio também fica vinculado à organização escolhida, e o proprietário dessa organização tem permissão para enviar.

Para uso privado ou apenas dentro de um workspace, a OpenAI orienta manter uma conexão MCP personalizada, sem envio ao diretório. Nesse caso, `abd.pedroso` pode continuar como dona.

Antes de uma publicação pública com a marca PetMi, deixar o plugin em uma organização da OpenAI controlada pela PetMi, com a verificação empresarial concluída. Assim, a administração do plugin continua com a empresa mesmo que a conta pessoal deixe de ser usada.

## Publicação

Onboarding, diretório e parceiros só depois de parecer jurídico e da homologação P0-D com dados fictícios.
