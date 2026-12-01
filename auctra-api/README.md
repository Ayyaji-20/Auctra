# Auctra API

TypeScript API for Auctra — Fastify + Prisma, with Postgres, Elasticsearch, and LocalStack (S3 + SQS) for local development.

**Reviewing this branch:** wiki [Branch Review — Issues 1 to 31](https://gitlab.com/auctra/auctra-api/-/wikis/Branch-Review-Issues-1-to-31) (terms, IDs, issue map). Batch accepted ≠ approved ≠ published.

## Tech stack

| Layer            | Choice                                               |
| ---------------- | ---------------------------------------------------- |
| Runtime          | Node.js 22+                                          |
| Language         | TypeScript                                           |
| HTTP             | Fastify 5                                            |
| Validation / env | Zod + dotenv                                         |
| ORM / DB         | Prisma 6 → PostgreSQL 17                             |
| Search           | Elasticsearch 8                                      |
| Object storage   | S3-compatible (LocalStack locally)                   |
| Messaging / SQS  | AWS SQS (LocalStack locally)                         |
| Logging          | Pino (stdout + rotated files + ES + daily S3 upload) |
| Local infra      | Docker Compose                                       |

### Code layout

```
HTTP → routes → modules (services) → dao (Prisma queries) → Postgres
```

Full map and flows: [`architecture_guide.md`](./docs/architecture_guide.md).

| Path                      | Role                                                                   |
| ------------------------- | ---------------------------------------------------------------------- |
| `src/routes/`             | HTTP handlers; validate with Zod via `parse*OrThrow` helpers           |
| `src/schemas/`            | Zod schemas for request query, params, body and stored JSON            |
| `src/modules/`            | Domain business logic and transactions (feature folders)               |
| `src/dao/`                | Prisma queries only                                                    |
| `src/http/`               | Guards, request actor, validation helpers, envelope, errors, paging    |
| `src/infra/`              | Prisma, Elasticsearch, S3, SQS, SES and logger setup (`createInfra`)   |
| `src/shared/`             | Pure helpers (hashing, dates, objects)                                 |
| `src/lib/`                | Small domain helpers (tokens, principal, rate limits, fingerprints)    |
| `src/interfaces/`         | Service input/output types                                             |
| `src/config/`             | Env validation and feature config                                      |
| `src/workers/`            | Separate processes: newsletter SQS workers, log shipper                |
| `scripts/`                | One-off and maintenance commands (reindex, backfill, repair, cleanup)  |
| `prisma/`                 | Schema + migrations                                                    |
| `test/`                   | Unit and HTTP tests (Vitest + Fastify `inject()`)                      |
| `contracts/ingestion/v1/` | Canonical ingestion contract v1 fixtures, manifest, and JSON Schemas   |

### API error responses

Failed requests return `{ success: false, error: { code, message, retryable, details }, meta }`.

- **`code`** — stable machine-readable identifier (e.g. `INVALID_QUERY`, `VERSION_CONFLICT`)
- **`message`** — human-readable summary
- **`details`** — optional array of field-level validation issues from Zod (`path`, `message`). Present on `400` validation failures across routes that use `parseQueryOrThrow`, `parseParamsOrThrow`, or `parseRequestBodyOrThrow` in `src/lib/zodValidation.ts`. Clients should treat `details` as additive metadata; rely on `code` for branching logic.

## Ingestion contract v1

Canonical scraper/API wire contract artifacts live under `contracts/ingestion/v1/`:

- `fixtures/` — deterministic valid/invalid payloads shared with scrapers
- `manifest.json` — fixture index, limits, schema paths, and aggregate checksum
- `schemas/` — JSON Schema artifacts generated from Zod (source of truth in `src/modules/ingestion/contracts/v1/`)

### Contract commands

| Command                              | What it does                                                                            | Why                                                                                     |
| ------------------------------------ | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `npm run contracts:schemas`          | Generate JSON Schemas from Zod into `contracts/ingestion/v1/schemas/`, then format them | Scrapers and offline tests consume JSON Schema; Zod in `src/` stays the source of truth |
| `npm run contracts:checksum`         | Recompute each fixture `sha256` and the aggregate `manifest.json` → `checksum`          | One fingerprint so API and scrapers agree on the same fixture set                       |
| `npm run contracts:print-pin`        | Print the pin JSON and Python constant snippet for scrapers                             | Share the checksum without editing the scraper repository from this repo                |
| `npm run contracts:hand-off`         | Runs `schemas` → `checksum` → `print-pin` in order                                      | Single step after any contract change before sharing with scrapers                      |
| `npm test -- test/unit/ingestion/v1` | Run contract unit tests only (no Postgres/ES required)                                  | Confirm fixtures, schemas, and Zod parsers stay aligned                                 |

After changing Zod, fixtures, or examples:

```bash
npm run contracts:hand-off
npm test -- test/unit/ingestion/v1
```

Share the printed pin values with scrapers so they can update their pin file and checksum constant, point `AUCTRA_API_CONTRACTS` at this commit’s `contracts/ingestion/v1`, and re-run their contract tests.

### Joint contract testing (#20)

The API owns the canonical **controlled HTTP integration** sequence (Joint Ingestion Test Runbook M3). Scraper-side offline tests run in `auctra-scrapers` when that checkout is available; this repo does not modify the scraper codebase.

| Command                   | What it does                                                                                                                            |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run test:joint`      | Manifest-driven HTTP + PostgreSQL sequence under `test/joint/` (M3 + M4; requires `npm run docker:up:infra`)                            |
| `npm run contracts:joint` | Offline API contract tests, optional scraper pin gate + `pytest tests/ingestion/v1` when `../auctra-scrapers` exists, then `test:joint` |

API-only (no scraper checkout):

```bash
npm run docker:up:infra
npm run build && npm run test:joint
```

Full cross-repo gate (both repos cloned side by side):

```bash
export AUCTRA_SCRAPERS_ROOT=../auctra-scrapers   # optional; default sibling path
npm run contracts:joint
```

**Fixture sync:** after any contract change, run `npm run contracts:hand-off`, then share `contracts:print-pin` output with the scraper team. They must update `manifest.pin.json` and `ingestion/v1/constants.py` in the same delivery cycle. Checksum mismatch fails `contracts:joint` before HTTP tests run.

**Scraper team checklist (not done in this repo):** update pin from `npm run contracts:print-pin`, set `AUCTRA_API_CONTRACTS` to this API commit’s `contracts/ingestion/v1`, run `pytest tests/ingestion/v1 -q`. If pytest is not installed locally, `contracts:joint` still enforces the pin checksum and runs API joint tests; set `CONTRACTS_JOINT_SKIP_SCRAPER=1` to skip the scraper pytest step explicitly.

### Scraper daemon schedule

Long-lived scraper daemons poll `GET /api/v1/ingestion/me` for runtime policy:

| Field                     | Meaning                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `status`                  | `ACTIVE` or `DISABLED` — the daemon crawls only when active                                                  |
| `nextRunAt`               | ISO 8601 UTC, or `null`. The daemon starts only when this time is due. `null` means no run is scheduled      |
| `scheduleIntervalSeconds` | Seconds added to `endedAt` to set the next `nextRunAt` after a close (default `86400`)                       |

Each scraper has its own row. BaankNet and Bankeauction do not share `nextRunAt`, so both can be due at once.

**Auth rules:**

- `GET /ingestion/me` — allowed for **disabled** scrapers (read-only config polling)
- All write routes (`POST /runs`, `/batches`, `POST /me`, etc.) — reject disabled scrapers with `403 SCRAPER_DISABLED`

**Auto-schedule:** every successful close sets `nextRunAt = endedAt + scheduleIntervalSeconds`, including a partial close (`isComplete: false`). A failed close uses `min(scheduleIntervalSeconds, 3600)`.

**Start a run now:** `PATCH /api/v1/scrapers/:id` with the current `version` and `nextRunAt` set to now or the past. `nextRunAt: null` does not start a run. On a local database the same change is:

```bash
psql "postgresql://auctra:auctra@localhost:5433/auctra" -c \
"UPDATE scrapers SET next_run_at = now() - interval '1 minute'
 WHERE code IN ('BANKNET_CRAWLER', 'C1_BANKEAUCTION');"
```

The daemon polls on startup, then about every 300 seconds. A process that is already waiting picks up the new time on its next poll.

**What a test run stores:** a new auction becomes a `DRAFT` ingestion candidate in the review queue. The same auction sent again is `HIDDEN_DUPLICATE` and does not add another visible row. Catalogue properties are created only after review approval.

**Scraper local testing:** [auctra-scrapers README](../auctra-scrapers/README.md) (enable both sources, short caps, what to look for in the logs). Demo Postman: `postman/Auctra-Demo-BankNet.postman_collection.json`. Smoke collection: `postman/Auctra-API.postman_collection.json`.

### Complete-run stale listing lifecycle (#27)

After a **full inventory** crawl completes, the API compares accepted (non-`INVALID`) candidate identities in that run against **ACTIVE** `SourceListing` rows in the same declared scope (e.g. `city` + `bank`). Listings not seen are marked `STALE_CANDIDATE` with `staleSinceRunId` — nothing is hard-deleted.

Stale evaluation runs automatically when **all** of these are true:

| Requirement                  | Detail                                                                                    |
| ---------------------------- | ----------------------------------------------------------------------------------------- |
| `mode`                       | `INVENTORY` only — `TARGETED` never stale-evaluates                                       |
| `scope.city` or `scope.bank` | at least one bound — unscoped inventory never stale-evaluates                             |
| `isComplete`                 | `true` — partial inventory closes skip stale evaluation                                   |
| `scope.pageLimit`            | must be absent — bounded test runs cannot complete as full inventory                      |
| Coverage counts              | `discoveredCount === submittedRecordCount + locallyRejectedCount` when `isComplete: true` |

### What `isComplete` means per mode

| Mode          | `isComplete: true`                                            | `isComplete: false`                                                |
| ------------- | ------------------------------------------------------------- | ------------------------------------------------------------------ |
| **TARGETED**  | This targeted slice is **done** — normal way to close the run | Paused / partial — run closed but not declaring the slice finished |
| **INVENTORY** | Full scoped inventory sweep is **done** (no `pageLimit`)      | Partial sweep — more inventory expected later                      |

| Run type                                    | Stale evaluation                           |
| ------------------------------------------- | ------------------------------------------ |
| `INVENTORY` + scoped + `isComplete: true`   | Yes — automatic scoped comparison          |
| `TARGETED` (any close)                      | No — use `INVENTORY` for removal detection |
| Partial close (`isComplete: false`), failed | No                                         |

**Scraper example (Bengaluru + Union Bank removal detection):**

```json
{
  "mode": "INVENTORY",
  "scope": {
    "city": "Bengaluru",
    "bank": "Union Bank"
  }
}
```

Close with `isComplete: true` after a full scoped sweep. For fixes, retries, or backfills, use `TARGETED` (or partial `INVENTORY` with `isComplete: false`) — no extra flags needed.

**Ops:** `GET /api/v1/operations/sourceListings` (`candidate:review`) lists catalogue source listings for the ops inbox; defaults to `status=STALE_CANDIDATE` (possibly removed after a full inventory complete). `PATCH /api/v1/operations/sourceListings/:id/archive` moves `STALE_CANDIDATE` → `ARCHIVED` with `version` + `reason`. Later observations can reactivate via the existing review flow (`REACTIVATED` → approval).

**Operator approvals:** Data Entry sends a `DRAFT` case with `POST /api/v1/operations/reviewCases/:id/submit` (`candidate:review`). Approvers (Legal / Bank / Finance) use `POST /api/v1/operations/reviewCases/:id/decisions` (`candidate:approve`) with `APPROVE`, `REJECT`, or `REQUEST_CHANGES`. **Catalogue rows are written only on the last required step yes.** Ingest stores candidates and opens review cases but does not pre-create properties.

### Recoverable real BAANKNET run (#21)

API **#21** is **evidence + documentation** plus an automated M4 interrupt/resume simulation — not new ingestion endpoints.

| Doc                                                                                                        | Purpose                                 |
| ---------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| [postman/Auctra-Demo-BankNet.postman_collection.json](postman/Auctra-Demo-BankNet.postman_collection.json) | Linear BankNet demo (one session token) |
| [postman/Auctra-API.postman_collection.json](postman/Auctra-API.postman_collection.json)                   | Local API smoke tests                   |

**Automated M4 guard:**

```bash
npm run docker:up:infra
npm run test:joint   # includes M4 interrupt/resume simulation (27 tests)
```

**Live BAANKNET evidence** requires scraper HTTP sink — see [auctra-scrapers README](../auctra-scrapers/README.md).

Steps:

1. Run a **bounded** BAANKNET crawl against local or staging API.
2. Interrupt after at least one durably accepted batch; resume with the same `clientRunId`.
3. Reconcile scraper totals with `GET /api/v1/ingestion/runs/:crawlRunId` (`reconciliation.countersMatch`).
4. Record the evidence table in GitLab issue #21.

## Prerequisites

- Git
- Docker Desktop (or Docker Engine + Compose)
- Node.js 22+ (needed for **Option B** host-mode API; optional if you only use Option A)
- Free ports: `3000`, `5433`, `9200` (and `4566` if you run LocalStack for S3/SQS)

> **Note:** Postgres is published on host port **5433** (not 5432) to avoid clashing with a local Homebrew/Library Postgres.

---

## Getting started (all steps)

Do these in order. Compose **does not** seed users or create BAANKNET. Seed does **not** create a Source or Scraper.

### Step 1 — Clone the project

```bash
git clone https://gitlab.com/auctra/auctra-api.git
cd auctra-api
```

Always run later commands from this folder (`pwd` should end with `auctra-api`).

### Step 2 — Create your env file

```bash
cp .env.example .env
```

Do **not** commit `.env`. A development API start upserts the local Super Admin. A production start does not create or reset that account. After migrate, run `npm run sync:permission` so permission rows exist for group assignment. Optionally `npm run db:seed` for local operator groups/users (not production). For a real environment, run `npm run admin:provision` once with `PROVISION_ADMIN_EMAIL`, `PROVISION_ADMIN_PASSWORD`, and `PROVISION_ADMIN_CONFIRM=true`. A second run leaves the existing account unchanged.

### Step 3 — Choose how you want to run

| Option              | What runs where                                    | Best for                              |
| ------------------- | -------------------------------------------------- | ------------------------------------- |
| **A — Full Docker** | Postgres + ES + API all in Compose                 | First-time setup, “just make it work” |
| **B — Host API**    | Infra in Docker, API via `npm run dev` on your Mac | Day-to-day coding (`dist/` + reload)  |

Follow **either** Option A **or** Option B below. Both need **`npm run sync:permission`** once after migrations (permission catalog for the admin UI).

---

### Option A — Full Docker (recommended first run)

#### Step 4A — Build and start everything

```bash
npm run docker:up
```

Same as `docker compose up --build -d`.
This starts:

- `postgres`
- `elasticsearch`
- `api` (prisma generate + migrate deploy + `npm run dev` → builds `dist/`)

#### Step 5A — Check containers

```bash
docker compose ps
```

All services should be `Up` (Postgres/ES ideally `healthy`).

#### Step 6A — Follow API logs

```bash
docker compose logs -f api
```

Wait until you see the server listening on port 3000. Exit logs with `Ctrl+C` (containers keep running).

#### Step 7A — Sync permissions (required once per DB)

Compose runs migrations. A development API start bootstraps the local Super Admin. Production startup does not. From the host (still in `auctra-api`):

```bash
npm install          # first time on the host, for Prisma
npx prisma generate
npm run sync:permission
```

Super Admin login (created on a development API start; password is intentionally short for local bootstrap only):

| Email                  | Role        | Notes                                                            |
| ---------------------- | ----------- | ---------------------------------------------------------------- |
| `superadmin@auctra.in` | Super Admin | Skips permission checks; create groups, sources, scrapers, users |

It does **not** create operator demo users, approver groups, Source, or Scraper. For local development you can optionally run `npm run db:seed` (Legal/Bank/Finance groups, ops/publisher/lead users, approver chain). Do **not** run seed in production. HTTP tests use `auctra_test` + `test/helpers/rbacFixture.ts` (not `db:seed` on API start).

#### Step 8A — Verify the API

```bash
curl -s http://localhost:3000/healthz
```

Expected:

```json
{ "status": "ok", "backend": "up", "postgres": "up", "elasticsearch": "up" }
```

Login (not `/api/v1/users` — that route needs `access:manage`):

```bash
curl -s -X POST http://localhost:3000/api/v1/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"superadmin@auctra.in","password":"a"}'
```

You should get `accessToken` (`at_…`) and `refreshToken` (`rt_…`). Use `Authorization: Bearer <accessToken>` on admin/ops/publish routes.

#### Step 9A — Stop (when done)

```bash
docker compose down          # stop containers, keep data
# or
docker compose down -v       # stop and delete DB / ES volumes
```

---

### Option B — API on your machine (infra in Docker)

#### Step 4B — Start infrastructure only

```bash
npm run docker:up:infra
npm run docker:ps
```

Same as `docker compose up -d postgres elasticsearch`. Run LocalStack separately when you need S3/SQS (see below).

#### Step 5B — Install Node dependencies

```bash
npm install
```

#### Step 6B — Generate Prisma Client, migrate, and sync permissions

```bash
npx prisma generate
npx prisma migrate deploy
npm run sync:permission
```

Super Admin is upserted when the API starts (Step 7B). Run `sync:permission` so permission rows exist before assigning groups.

For a completely fresh wipe (drops data, re-applies migrations):

```bash
npm run db:reset
npm run sync:permission
npm run db:seed   # optional local demo operators; skip in production
```

#### Step 7B — Start the API

```bash
npm run dev
```

Leave this terminal open. You should see “Server listening…”.

#### Step 8B — Verify the API

In a **second** terminal (still inside `auctra-api`):

```bash
curl -s http://localhost:3000/healthz

curl -s -X POST http://localhost:3000/api/v1/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"superadmin@auctra.in","password":"a"}'
```

#### Step 9B — Stop

- API: `Ctrl+C` in the `npm run dev` terminal
- Infra: `docker compose down` (or `down -v` to wipe data)

For Option B, `.env` must keep **localhost** URLs:

- `DATABASE_URL=...@localhost:5433/...`
- `ELASTICSEARCH_URL=http://localhost:9200`
- `S3_ENDPOINT=http://localhost:4566` (LocalStack)
- `S3_PUBLIC_ENDPOINT` optional — presigned upload URLs for scrapers; defaults to `S3_ENDPOINT`

(Compose overrides these only for the `api` **container** in Option A.)

---

## Server deployment (production image)

`docker-compose.yml` is for development: it bind-mounts the code and runs `npm run dev`
(TypeScript in watch mode, about 1 GB). Servers use `docker-compose.prod.yml` instead, which runs
the compiled API (about 100 MB). Both use the project name `auctra-api`, so Postgres and
Elasticsearch data carry over. Run only one of them at a time.

```bash
docker compose -f docker-compose.yml down
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml --profile newsletter up -d
```

- `migrate` applies pending migrations and exits; `api` starts only after it succeeds.
- Ops scripts run in the `tools` image, for example
  `docker compose -f docker-compose.prod.yml run --rm tools npm run index:workflow`.
- Postgres (5433) and Elasticsearch (9200) listen on `127.0.0.1` only; use an SSH tunnel to reach them.
- `NODE_ENV` comes from `.env`. With `NODE_ENV=production` the API also requires `JWT_SECRET`,
  `NEWSLETTER_TRIGGER_SECRET`, `FRONTEND_URL`, `API_PUBLIC_URL` and non-LocalStack AWS endpoints.

## Ports

| Service                                                                    | URL / port            |
| -------------------------------------------------------------------------- | --------------------- |
| API                                                                        | http://localhost:3000 |
| Postgres (host)                                                            | `localhost:5433`      |
| Elasticsearch                                                              | http://localhost:9200 |
| LocalStack (S3, SQS, SES; run separately, set up with `npm run aws:local`) | http://localhost:4566 |

## Useful API endpoints

| Method | Path                                            | Auth                | Purpose                                               |
| ------ | ----------------------------------------------- | ------------------- | ----------------------------------------------------- |
| `GET`  | `/healthz`                                      | None                | App, Postgres, Elasticsearch                          |
| `POST` | `/api/v1/auth/login`                            | None                | Email + password → `at_` / `rt_` tokens               |
| `POST` | `/api/v1/sources`                               | `source:manage`     | Create BAANKNET (not seeded)                          |
| `POST` | `/api/v1/scrapers`                              | `scraper:manage`    | Register scraper; secret `ak_…` shown once            |
| `GET`  | `/api/v1/operations/reviewCases`                | `candidate:review`  | Open cases — this is `reviewCaseId`                   |
| `POST` | `/api/v1/operations/reviewCases/:id/submit`     | `candidate:review`  | Send for Approval (`reviewCase.version`)              |
| `POST` | `/api/v1/operations/reviewCases/:id/decisions`  | `candidate:approve` | Step approve / reject / request-changes               |
| `POST` | `/api/v1/operations/properties/:id/publication` | `property:publish`  | Publish (`property.version`, not review-case version) |
| `GET`  | `/api/v1/public/properties`                     | None                | Live listings only (`publicId`)                       |
| `GET`  | `/api/v1/users`                                 | `access:manage`     | Admin user list — not a public smoke test             |

### IDs (do not mix these)

| ID             | What it is                             | Next request                                                        |
| -------------- | -------------------------------------- | ------------------------------------------------------------------- |
| `reviewCaseId` | Open review case                       | Get / approve that case                                             |
| `candidateId`  | One ingest row                         | Detail only if you need it; do not approve here when a case is open |
| `propertyId`   | Internal property UUID (after approve) | Publish `/operations/properties/:propertyId/publication`            |
| `publicId`     | Public property UUID (after publish)   | `GET /public/properties/:publicId`                                  |
| `crawlRunId`   | API run UUID                           | Ingest `/runs/:crawlRunId/…`                                        |
| `clientRunId`  | Scraper’s run key                      | Start-run replay only                                               |
| `sourceId`     | Source UUID                            | Register scraper; list filters (`?sourceId=…`)                      |

Human Bearer: `at_…`. Scraper Bearer: `ak_<keyId>.<secret>`. Each row’s `version` is its own — approve uses review-case version, publish uses property version.

Full glossary: wiki [Branch Review — Issues 1 to 31](https://gitlab.com/auctra/auctra-api/-/wikis/Branch-Review-Issues-1-to-31).

### First BankNet path after bootstrap

1. Login as `superadmin@auctra.in` / `a`.
2. `POST /api/v1/sources` `{ "name": "BankNet", "baseUrl": "https://baanknet.com" }` (code is derived from `name`).
3. `POST /api/v1/scrapers` with that `sourceId`. Copy `scraperCredential` (`ak_….secret`) into the scraper env. It is shown once.
4. `PATCH /api/v1/scrapers/:id` `{ "version": 1, "nextRunAt": "<now or past UTC>", "scheduleIntervalSeconds": 3600 }`. Repeat for the Bankeauction scraper (`C1_BANKEAUCTION`) when both should run. `nextRunAt: null` leaves the daemon waiting.
5. Run the scrapers (`python run.py scrapers` in auctra-scrapers, with both sources enabled). Then login as Operations and list **`/operations/reviewCases?status=OPEN`** — not `properties`. Repeat submissions of an auction already stored stay hidden.
6. Approve the review case. Property is `DRAFT`.
7. Login as Publisher. Publish with **property** `version` (usually `1`).
8. Anonymous `GET /api/v1/public/properties`.

If publish returns `422 PROPERTY_NOT_PUBLISHABLE`, the auction is still `DRAFT` (BankNet sent no start time). Pick another case that has `auctionStartsAt`.

## Database workflow (Prisma Migrate)

Schema lives in **`prisma/schema.prisma`**. Change the model there, then create a migration — Prisma generates the SQL.

| Command                    | What it does                                                                                                            |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `npm run db:migrate`       | Dev: edit schema → create + apply a migration                                                                           |
| `npm run db:deploy`        | Apply existing migrations (CI / Docker / teammates)                                                                     |
| `npm run db:generate`      | Regenerate Prisma Client                                                                                                |
| `npm run sync:permission`  | Upsert permission rows from the TypeScript `Permission` enum (run after migrate; not on API start)                      |
| `npm run db:seed`          | **Optional local/dev only:** operator groups/users + approver chain. Uses the enum via `syncPermissions`. Not for prod. |
| `npm run db:reset`         | **Wipe** DB, re-apply migrations (`--skip-seed`; run `sync:permission` and optionally `db:seed`)                        |
| `npm run db:studio`        | Browse DB in the browser                                                                                                |

### Day-to-day schema change

1. Edit `prisma/schema.prisma`.
2. Create and apply a migration:

```bash
npm run db:migrate
# name it e.g. add_user_name
```

3. Commit both `schema.prisma` and the new folder under `prisma/migrations/`.

### Fresh local DB

```bash
npm run db:reset
npm run sync:permission
npm run db:seed   # optional local demo operators; skip in production
```

Docker API startup runs `prisma migrate deploy` and bootstraps Super Admin automatically (never reset in Compose).

### Publication and public discovery

- Approval materializes reviewed catalogue rows as `DRAFT`; it does not make a
  property public.
- `POST /api/v1/operations/properties/:id/publication` publishes (`ACTIVE`) or
  returns a property to `DRAFT`. Publish upserts Elasticsearch; unpublish
  deletes it. `PATCH /api/v1/operations/properties/:id/archive` retires a
  property (`ARCHIVED`) and deletes the search document.
- `GET /api/v1/public/properties` provides live-only search/catalogue
  cards. `GET /api/v1/public/properties/:publicId` provides structured detail.
- Approved public photos/documents are returned through short-lived signed S3
  URLs. Raw source snapshots and storage paths are never public.

See `docs/PUBLICATION.md`, `docs/PUBLIC_DISCOVERY.md`, and
`docs/PUBLIC_PROPERTY_FIELDS.md`.

---

## npm / Prisma commands

| Command                       | What it does                                                                                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `npm install`                 | Install dependencies from `package-lock.json`                                                                            |
| `npm run dev`                 | Build to `dist/`, then `tsc -w` + `node --watch` (hot reload)                                                            |
| `npm run docker:up`           | Start full Compose stack (PG + ES + LocalStack + API)                                                                    |
| `npm run docker:up:infra`     | Start infra only (for host `npm run dev`)                                                                                |
| `npm run docker:down`         | Stop containers (keep volumes)                                                                                           |
| `npm run docker:down:volumes` | Stop and wipe volumes                                                                                                    |
| `npm run docker:ps`           | Container status                                                                                                         |
| `npm run docker:logs`         | Follow API container logs                                                                                                |
| `npm run docker:restart`      | After `git pull`: restart the API (reinstall, migrate, build), wait until healthy, then restart the newsletter workers   |
| `npm run build`               | Compile TypeScript → `dist/`                                                                                             |
| `npm start`                   | Build then run `dist/server.js`                                                                                          |
| `npm test`                    | Run Vitest (unit + HTTP inject). Full suite needs Postgres + ES (`npm run docker:up:infra`); contract tests alone do not |
| `npm run test:joint`          | Joint ingestion contract HTTP sequence (`test/joint/`); needs Postgres + ES                                              |
| `npm run contracts:joint`     | Cross-repo contract gate: offline tests + optional scraper pin/pytest + `test:joint`                                     |
| `npm run verify`              | Clean-checkout gate: `build` + `typecheck` + `lint` + `test`                                                             |
| `npm run typecheck`           | `tsc --noEmit` for `src/`, tests, and `scripts/`                                                                         |
| `npm run lint`                | Complexity gate (`scripts/checkComplexity.mjs`) + Prettier on `src/`, `test/`, `contracts/ingestion/v1/`, and `scripts/` |
| `npm run lint:fix`            | Prettier write on the same paths as `lint`                                                                               |
| `npm run contracts:schemas`   | Generate + format ingestion JSON Schemas from Zod                                                                        |
| `npm run contracts:checksum`  | Refresh fixture hashes and `manifest.json` checksum                                                                      |
| `npm run contracts:print-pin` | Print the manifest pin text for scrapers (does not edit other repos)                                                     |
| `npm run contracts:hand-off`  | `schemas` + `checksum` + `print-pin` after contract changes                                                              |
| `npm run db:migrate`          | Create + apply a new migration (`migrate dev`)                                                                           |
| `npm run db:deploy`           | Apply pending migrations (`migrate deploy`)                                                                              |
| `npm run db:generate`         | Generate Prisma Client                                                                                                   |
| `npm run sync:permission`     | Upsert permission catalog from `src/modules/access/permissions.ts`                                                       |
| `npm run db:seed`             | Optional local demo groups/users (`prisma/seed.ts`). Not used on API start or in production.                             |
| `npm run db:reset`            | Wipe DB + migrate (`--skip-seed`; run `sync:permission` and optionally `db:seed`)                                        |
| `npm run db:studio`           | Browse DB in the browser                                                                                                 |
| `npm run index:review-cases`  | Rebuild the `operations_review` index                                                                                    |
| `npm run index:workflow`      | Rebuild the `operations_catalogue_workflow` index                                                                        |
| `npm run es:reset`            | Drop and rebuild every search index                                                                                      |
| `npm run worker:*`            | Run a worker on the host: `newsletter-processing`, `newsletter-email`, `log-shipper`                                     |
| `npm run admin:provision`     | Create the production super admin                                                                                        |
| `npm run cleanup:expired`     | Remove expired sessions, tokens, rate-limit buckets and idempotency rows                                                 |
| `npm run logs:cleanup`        | Remove old entries from the `auctra-logs` index                                                                          |
| `npm run fingerprints:recompute` | Rewrite stored address fingerprints after the rule changes                                                            |
| `npm run legacy:resubmit`     | Move old approval rounds onto the paired workflow (`--help`)                                                             |
| `npm run backfill:signoffs`   | One-off after the 2026-10-29 migrations: copy approval proof out of the audit log (`-- --dry-run`)                       |
| `npm run repair:hidden-documents` | One-off after the 2026-10-29 fix: un-hide files hidden by another listing (`-- --dry-run`)                           |

HTTP tests use real Postgres and Elasticsearch. Each run creates its own database (`auctra_test_run_…`, migrated automatically) and drops it afterwards, so the local `auctra` database is left alone.

### Local AWS / LocalStack Setup (Same as Scrapers)

Just like `auctra-scrapers`, infrastructure provisioning (SQS queues, S3 storage) is decoupled from the backend application logic. In production, these are managed via CDK/IaC.

After starting LocalStack (either via LocalStack Desktop app or Docker Compose), create the S3 bucket and SQS queues once with the AWS CLI:

#### Mac / Linux (Bash):

```bash
export AWS_ENDPOINT_URL="http://localhost:4566"
export AWS_REGION="ap-south-1"
export AWS_ACCESS_KEY_ID="test"
export AWS_SECRET_ACCESS_KEY="test"

# 1. Create S3 Storage Bucket
aws s3 mb s3://auctra-storage --endpoint-url "$AWS_ENDPOINT_URL" --region "$AWS_REGION"

# 2. Create SQS Newsletter Processing Queue with DLQ
QUEUE="newsletter-processing-queue"
aws sqs create-queue --queue-name "${QUEUE}-dlq" --endpoint-url "$AWS_ENDPOINT_URL" --region "$AWS_REGION"
DLQ_URL=$(aws sqs get-queue-url --queue-name "${QUEUE}-dlq" --endpoint-url "$AWS_ENDPOINT_URL" --region "$AWS_REGION" --output text)
DLQ_ARN=$(aws sqs get-queue-attributes --queue-url "$DLQ_URL" --attribute-names QueueArn --endpoint-url "$AWS_ENDPOINT_URL" --region "$AWS_REGION" --query "Attributes.QueueArn" --output text)

ATTRS=$(mktemp)
cat > "$ATTRS" <<EOF
{
  "VisibilityTimeout": "120",
  "RedrivePolicy": "{\"deadLetterTargetArn\":\"${DLQ_ARN}\",\"maxReceiveCount\":\"5\"}"
}
EOF

aws sqs create-queue \
  --queue-name "$QUEUE" \
  --attributes "file://${ATTRS}" \
  --endpoint-url "$AWS_ENDPOINT_URL" \
  --region "$AWS_REGION"

# 3. Create SQS Newsletter Email Queue with DLQ
QUEUE="newsletter-email-queue"
aws sqs create-queue --queue-name "${QUEUE}-dlq" --endpoint-url "$AWS_ENDPOINT_URL" --region "$AWS_REGION"
DLQ_URL=$(aws sqs get-queue-url --queue-name "${QUEUE}-dlq" --endpoint-url "$AWS_ENDPOINT_URL" --region "$AWS_REGION" --output text)
DLQ_ARN=$(aws sqs get-queue-attributes --queue-url "$DLQ_URL" --attribute-names QueueArn --endpoint-url "$AWS_ENDPOINT_URL" --region "$AWS_REGION" --query "Attributes.QueueArn" --output text)

ATTRS=$(mktemp)
cat > "$ATTRS" <<EOF
{
  "VisibilityTimeout": "120",
  "RedrivePolicy": "{\"deadLetterTargetArn\":\"${DLQ_ARN}\",\"maxReceiveCount\":\"5\"}"
}
EOF

aws sqs create-queue \
  --queue-name "$QUEUE" \
  --attributes "file://${ATTRS}" \
  --endpoint-url "$AWS_ENDPOINT_URL" \
  --region "$AWS_REGION"
```

#### Windows (PowerShell):

```powershell
$env:AWS_ENDPOINT_URL = "http://localhost:4566"
$env:AWS_REGION = "ap-south-1"
$env:AWS_ACCESS_KEY_ID = "test"
$env:AWS_SECRET_ACCESS_KEY = "test"

# S3 Storage Bucket
aws s3 mb s3://auctra-storage --endpoint-url $env:AWS_ENDPOINT_URL --region $env:AWS_REGION

# Newsletter Processing Queue + DLQ
$QUEUE = "newsletter-processing-queue"
aws sqs create-queue --queue-name "$QUEUE-dlq" --endpoint-url $env:AWS_ENDPOINT_URL --region $env:AWS_REGION
$DLQ_URL = aws sqs get-queue-url --queue-name "$QUEUE-dlq" --endpoint-url $env:AWS_ENDPOINT_URL --region $env:AWS_REGION --output text
$DLQ_ARN = aws sqs get-queue-attributes --queue-url $DLQ_URL --attribute-names QueueArn --endpoint-url $env:AWS_ENDPOINT_URL --region $env:AWS_REGION --query "Attributes.QueueArn" --output text

$json = @"
{
  "QueueName": "$QUEUE",
  "Attributes": {
    "VisibilityTimeout": "120",
    "RedrivePolicy": "{\"deadLetterTargetArn\":\"$DLQ_ARN\",\"maxReceiveCount\":\"5\"}"
  }
}
"@
$path = Join-Path $env:TEMP "auctra-processing-sqs.json"
[System.IO.File]::WriteAllText($path, $json)
aws sqs create-queue --cli-input-json "file://$($path -replace '\\','/')" --endpoint-url $env:AWS_ENDPOINT_URL --region $env:AWS_REGION

# Newsletter Email Queue + DLQ
$QUEUE = "newsletter-email-queue"
aws sqs create-queue --queue-name "$QUEUE-dlq" --endpoint-url $env:AWS_ENDPOINT_URL --region $env:AWS_REGION
$DLQ_URL = aws sqs get-queue-url --queue-name "$QUEUE-dlq" --endpoint-url $env:AWS_ENDPOINT_URL --region $env:AWS_REGION --output text
$DLQ_ARN = aws sqs get-queue-attributes --queue-url $DLQ_URL --attribute-names QueueArn --endpoint-url $env:AWS_ENDPOINT_URL --region $env:AWS_REGION --query "Attributes.QueueArn" --output text

$json = @"
{
  "QueueName": "$QUEUE",
  "Attributes": {
    "VisibilityTimeout": "120",
    "RedrivePolicy": "{\"deadLetterTargetArn\":\"$DLQ_ARN\",\"maxReceiveCount\":\"5\"}"
  }
}
"@
$path = Join-Path $env:TEMP "auctra-email-sqs.json"
[System.IO.File]::WriteAllText($path, $json)
aws sqs create-queue --cli-input-json "file://$($path -replace '\\','/')" --endpoint-url $env:AWS_ENDPOINT_URL --region $env:AWS_REGION
```

#### Confirm in LocalStack Desktop:

In **LocalStack Desktop** → Select Region **`ap-south-1`**:

- **Resources** → **SQS**: verify `newsletter-processing-queue`, `newsletter-processing-queue-dlq`, `newsletter-email-queue`, `newsletter-email-queue-dlq`.
- **Resources** → **S3**: verify `auctra-storage`.

### Before opening a merge request

From a clean checkout, after `cp .env.example .env` and `npm install`:

```bash
npm run docker:up:infra
npm run verify
```

`npm run verify` runs `build`, `typecheck`, `lint`, and `test`.

To run tests alone after infra is up:

```bash
npm test
```

### Check the running API

Use Option A (`npm run docker:up`) or Option B (`npm run docker:up:infra` then `npm run dev`):

```bash
docker compose ps
curl -s http://localhost:3000/healthz
curl -s -X POST http://localhost:3000/api/v1/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"superadmin@auctra.in","password":"a"}'
curl -s 'http://localhost:9200/auctra-logs/_search?pretty' | head -20
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:4566/_localstack/health
```

`/healthz` should return `{ "status": "ok", "backend": "up", "postgres": "up", "elasticsearch": "up" }`. Login should return `accessToken` / `refreshToken`. After a DB wipe, rebuild search with `npm run index:review-cases` and `npm run index:workflow` (public property search reads Postgres directly and needs no rebuild) so Elasticsearch does not keep leftover docs. Re-run `npm run index:review-cases` after ES incidents to heal missing documents in-place. Run `npm run migrate:review-cases` after review-case mapping changes to perform a zero-downtime Elasticsearch index swap via aliases.

## Production deployment

The API is one Node process; batch acceptance, catalogue observation and review-case attachment all run inside it. The newsletter adds two separate SQS worker processes (`npm run worker:newsletter-processing`, `npm run worker:newsletter-email`; in Docker Compose they are the `newsletter-processing-worker` and `newsletter-email-worker` services in the `newsletter` profile, started on demand with `npm run docker:newsletter:start` (also `:stop`, `:restart`, `:status`, `:logs`)), and an OS cron calls `POST /api/v1/public/newsletter/trigger` with the `x-cron-secret` header.

The future AWS topology, environment-qualified resource names, security boundaries, backups, and one-off property index repair task are defined in the wiki [AWS Resources](https://gitlab.com/auctra/auctra-api/-/wikis/AWS-Resources). The scraper-owned SQS listing queue is outside this API. The API itself uses SQS only for the newsletter queues; Lambda is future work.

### Deploy order

1. **Apply database migrations** (before or as part of container start):

```bash
npm run db:deploy
npm run sync:permission
```

2. **Build and start the API** (Super Admin user/group upsert on listen):

```bash
npm run build
npm start
```

For Docker Compose (dev), the `api` service already runs `prisma migrate deploy` before `npm run dev`. In production, run `db:deploy` explicitly, then start the built app (`dist/server.js`).

### Health and shutdown

| Check                | How                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------- |
| Liveness / readiness | `GET /healthz` — app, Postgres, and Elasticsearch                                           |
| Graceful stop        | Send `SIGTERM` or `SIGINT`; the server closes Fastify and stops the log shipper before exit |

Allow in-flight HTTP requests to finish during rolling deploys. Avoid `kill -9` while batches are being accepted.

### Ingestion recovery model

| Scenario                                                           | Behaviour                                                          |
| ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| Scraper retries the **same batch** with the same `Idempotency-Key` | `200` replay with the stored acceptance payload; no duplicate rows |
| Scraper sends a **different payload** under the same key           | `409 IDEMPOTENCY_KEY_REUSED`                                       |
| Run closed while batch in flight                                   | `409 RUN_CLOSED`                                                   |
| Sequence gap or race                                               | `409 BATCH_SEQUENCE_CONFLICT` or `409 RUN_STATE_CONFLICT`          |

**Batch acceptance** is durable in a single Postgres transaction (batch row, candidates, counters, idempotency record).

**Catalogue observation** runs **inline immediately after** that transaction commits — one observation per valid record, each in its own short transaction. Observation side effects are idempotent per `requestId` (derived from idempotency key + `recordKey`).

**Operator note:** if the API process dies **after** the batch transaction commits but **before** all inline observations finish, a scraper retry returns `200` replay and does **not** re-run observations. In that rare case, look for `VALID` candidates on the accepted batch that lack expected catalogue linkage or review-case attachment and correct manually (or re-ingest after investigation). Prefer graceful shutdown and health-checked rollouts to avoid this window.

### Pre-deploy verification

```bash
npm run docker:up:infra   # or point env at staging Postgres + ES
npm run verify
```

`verify` runs build, typecheck, complexity + Prettier lint, and the full test suite.

## Environment variables

Copy from `.env.example`. Important groups:

| Group         | Vars                                                                                                      |
| ------------- | --------------------------------------------------------------------------------------------------------- |
| App           | `NODE_ENV`, `PORT`, `LOG_LEVEL`, `TRUST_PROXY`, `SHUTDOWN_TIMEOUT_MS`, `FRONTEND_URL`, `API_PUBLIC_URL`    |
| Auth          | `JWT_SECRET`, `LOGIN_*_TOKEN_EXPIRE_SECONDS`, `AUTH_FAILURE_*`, `PASSWORD_RESET_TTL_MIN`, `EMAIL_VERIFICATION_TTL_MIN` |
| Postgres      | `DATABASE_URL`, optional `DATABASE_REPLICA_URL` (newsletter matching, public list), `POSTGRES_*`, optional `TEST_DATABASE_URL` |
| Elasticsearch | `ELASTICSEARCH_URL`, `ELASTICSEARCH_*_INDEX` (logs, properties, catalogue, catalogue workflow, review cases), `LOG_TO_ELASTICSEARCH` |
| Logging       | `LOG_DIR`, `LOG_RETENTION_DAYS`, `LOG_SHIP_INTERVAL_MS`                                                   |
| S3            | `S3_*`, `S3_BUCKET`, `LOGS_S3_PREFIX`, `INGESTION_UPLOAD_URL_TTL_SEC`, `PUBLIC_ASSET_URL_TTL_SEC`         |
| Public search | `PUBLIC_DISCOVERY_RATE_LIMIT_*`, `PUBLIC_DISCOVERY_SEARCH_TIMEOUT_MS`                                     |
| Email (SES)   | `EMAIL_DRIVER`, `EMAIL_FROM*`, `EMAIL_TEMPLATE_DIR`, `AWS_REGION`, `AWS_SES_*`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` |
| Newsletter    | `QUEUE_DRIVER`, `AWS_SQS_*`, `NEWSLETTER_PROCESSING_QUEUE`, `NEWSLETTER_EMAIL_QUEUE`, `NEWSLETTER_*_INTERVAL_DAYS`, `NEWSLETTER_MAX_CRITERIA`, `NEWSLETTER_UNSUBSCRIBE_SECRET`, `NEWSLETTER_TRIGGER_SECRET` (required in production) |

Secrets live in `.env` only. Compose uses `env_file: .env` — passwords are **not** hardcoded in `docker-compose.yml`.

Inside the `api` container (Option A), Compose overrides hostnames:

- `DATABASE_URL` → `@postgres:5432`
- `ELASTICSEARCH_URL` → `http://elasticsearch:9200`
- `S3_ENDPOINT` → `http://localstack:4566` (API → LocalStack inside Compose)
- `S3_PUBLIC_ENDPOINT` → `http://localhost:4566` (presigned PUT URLs for host-side scrapers)
- `AWS_SQS_ENDPOINT` → `http://localstack:4566`

## Logs

| Destination             | Where                                                                                                                                                                                                                        |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Terminal / Compose      | `docker compose logs -f api` or host stdout                                                                                                                                                                                  |
| Disk (rotated, ~7 days) | `logs/`                                                                                                                                                                                                                      |
| Elasticsearch           | index `auctra-logs` (created on API start)                                                                                                                                                                                   |
| S3                      | bucket `S3_BUCKET`; logs under `LOGS_S3_PREFIX/`; ingestion assets under `ingestion/{sourceCode}/{recordKeySlug}/{photos\|documents\|snapshots}/{filename}` (no crawl run id in the path; unchanged checksum+size skips PUT) |

```bash
ls logs/
curl -s 'http://localhost:9200/auctra-logs/_search?pretty' | head -40
```

## Data retention and cleanup

Business data (properties, auctions, listings, candidates, review cases, documents, users, audit events) is never hard-deleted; it is soft-deleted or archived.

Five technical tables only hold short-lived rows and grow without limit unless cleaned. Nothing deletes them automatically, so **run the cleanup regularly (weekly is enough)**:

```bash
npm run cleanup:expired
```

In production (tools image):

```bash
docker compose -f docker-compose.prod.yml run --rm tools npm run cleanup:expired
```

| Table                       | What a row is                    | Deleted when                    |
| --------------------------- | -------------------------------- | ------------------------------- |
| `human_sessions`            | Login session token              | 30 days after it expired        |
| `password_reset_tokens`     | One-time password reset link     | 1 day after it expired          |
| `email_verification_tokens` | One-time email verification link | 1 day after it expired          |
| `auth_rate_limit_buckets`   | Login attempt counter            | As soon as its window expired   |
| `idempotency_records`       | Scraper request replay record    | As soon as it expired (30 days) |

Rows are deleted in batches of 1,000 and each batch re-checks expiry, so it is safe to run while the API is live. It prints how many rows were deleted per table. Take a database backup first if you want to keep login history beyond 30 days.

## Common issues

**`role "auctra" does not exist` on port 5432**  
Local Postgres is stealing `5432`. This project uses host port **5433**.

```bash
lsof -iTCP:5432 -sTCP:LISTEN
lsof -iTCP:5433 -sTCP:LISTEN
```

**`docker compose`: no configuration file**  
You are not in `auctra-api/`:

```bash
pwd
cd path/to/auctra-api
```

**Port 3000 already in use**  
Stop host `npm run dev` before starting the Compose `api` service.

**Prisma migrate in Docker**  
Containers use `migrate deploy`. Use `db:migrate` (`migrate dev`) on the host when creating new migrations.

## Project structure (high level)

```
auctra-api/
  docker-compose.yml
  Dockerfile.dev
  .env.example
  prisma/
    schema.prisma
    seed.ts
    migrations/
  test/
    unit/
    http/
    integration/
    joint/
    helpers/
  contracts/
    ingestion/v1/
  scripts/
  src/
    app.ts
    server.ts
    config/
    dao/
    http/
    infra/
    interfaces/
    lib/
    modules/
      access/ audit/ auth/ catalogue/ discovery/ email/ ingestion/
      maintenance/ newsletter/ operations/ scrapers/ sources/ users/
    routes/
      auth/ groups/ ingestion/ operations/ permissions/ public/
      scrapers/ sources/ users/
    schemas/
    shared/
    templates/
    workers/
```
