# Auctra Admin UI

Internal administration console for Auctra, built with Next.js, TypeScript, Tailwind CSS, shadcn/ui, and Zustand.

## Prerequisites

- Node.js 20.9 or later
- npm 10 or later

## Local development

```bash
npm ci
cp .env.example .env.local
npm run dev
```

UI always runs at [http://localhost:3001](http://localhost:3001).


### Sign-in

Login calls `POST /api/v1/auth/login` on the Auctra API through the Next.js
session route. Set `NEXT_PUBLIC_API_URL` to the API origin (for local API on
port 3000, use `http://localhost:3000`). Tokens are stored in httpOnly cookies;
the client store keeps profile details for the sidebar.

API rate limits return 429 and lock the form for 60 seconds via `retryAt`.

Unauthenticated visits to `/admin` redirect to `/login`.

## Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_API_URL` | Yes (for auth) | Base URL for the Auctra API (e.g. `http://localhost:3000`). |
| `NEXT_PUBLIC_USE_FIXTURES` | No | Unused by pages. Lists always call the Auctra API. |

Never commit `.env.local` or credentials.

## Quality checks

```bash
npm run lint
npm run typecheck
npm run build
```

GitLab CI runs the same checks on every push and merge request.

## Project structure

- `src/app` — App Router routes (`/login`, `/admin/...`)
- `src/components/ui` — shadcn primitives
- `src/components/brand`, `auth`, `layout`, `shared` — composed UI
- `src/stores` — Zustand auth and mobile-nav state
- `src/lib/api` — typed client, fixtures, resource modules
- `docs/API_CONTRACT.md` — proposed list/detail contract and open backend decisions
- `src/proxy.ts` — session cookie gate for `/admin`
- `test/unit` — unit tests, mirroring the `src` layout

## Deployment

Build the production bundle with `npm run build` and serve it with `npm run start`.
