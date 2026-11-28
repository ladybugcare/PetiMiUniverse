# PetMi — site institucional (`@petimi/petmi-web`)

Landing institucional do ecossistema PetMi. SPA estática (Vite + React + TypeScript), sem dependência do Hub, do Shift ou do backend.

- Domínio alvo: `https://petmi.app`
- Dev local: `npm run dev:petmi-web` (porta **3003**)
- Build: `npm run build:petmi-web`

URLs e status de produtos ficam centralizados em [`src/config/site.ts`](src/config/site.ts).

## Vercel

- Root Directory: `apps/petmi-web`
- Config: [`vercel.json`](vercel.json) (install na raiz do monorepo, output `dist`)
- Criar projeto Vercel dedicado (ex.: `petmi-web`), separado de `petmi-hub` e `peti-vet`

## Cutover de domínios (ops)

Hoje `petmi.app` aponta para o Shift (`frontend/` / projeto `peti-vet`). Sequência segura:

1. Associar `shift.petmi.app` ao projeto Vercel do Shift e validar a app nesse domínio.
2. Atualizar Hub: `VITE_VET_WEB_URL=https://shift.petmi.app` (hoje ainda pode apontar para `https://petmi.app`).
3. Revisar envs do Shift que referenciem o apex e CORS (`PRODUCTION_ORIGINS` já prevê `shift.petmi.app`).
4. Mover `petmi.app` (e `www`, se houver) para este projeto institucional.
5. Atualizar docs de arquitetura (`backend/RAILWAY.md`, runbooks) — apex = institucional; Shift = `shift.petmi.app`.

Não publicar a landing no apex antes do passo 1–2, para não derrubar a home pública do Shift nem o link Vet no login do Hub.

## Fora de escopo (por enquanto)

- Screenshots reais do Hub
- Páginas de privacidade / termos / e-mail de contato
- Links para `match.petmi.app` ou `shift.petmi.app` na landing (produtos futuros = “Em breve”, sem href de domínio)
