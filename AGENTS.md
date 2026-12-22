# Instruções para agentes (IA e colaboradores)

## Idioma: português do Brasil (obrigatório)

- **Respostas e explicações**: sempre em **português do Brasil** (pt-BR), com vocabulário e registro usados no Brasil.
- **Projeto brasileiro**: textos voltados a usuários, documentação, mensagens de commit/PR (quando forem em português), comentários em código e qualquer redação produzida neste repositório devem seguir **gramática e convenções do português do Brasil**, não do português de Portugal.
- **Evitar**: construções, ortografia e léxico típicos de Portugal (por exemplo: preferir termos como *celular*, *aplicativo*, *usuário*, *logar* / *acessar* conforme o padrão do time — sempre no registro brasileiro).

Esta convenção é fixa para este projeto.

## Sem print (obrigatório)

A usuária **não quer print**. Print, screenshot e captura de tela gastam muitos tokens e ela não pediu isso.

- **Não** tire print, screenshot ou captura de tela.
- **Não** use `browser_take_screenshot`, `computer_screenshot`, `screencapture`, screenshot do Playwright nem qualquer outra captura de tela.
- **Não** abra nem leia arquivos de imagem (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`) para conferir tela, layout ou resultado.
- **Não** coloque, anexe nem mostre prints na resposta.
- **Não** abra o navegador nem interaja com páginas para produzir ou conferir print.
- Verificar UI, layout ou fluxo no navegador **não** autoriza print.
- Só tire print se a mensagem atual da usuária pedir isso de forma explícita, com palavras como “tire um print” ou “tire um screenshot”.
- Para conferir o trabalho, use código, testes no terminal e descrição em texto.
- Testes automatizados no terminal podem rodar normalmente, desde que o agente não abra nem anexe as imagens geradas por eles.
