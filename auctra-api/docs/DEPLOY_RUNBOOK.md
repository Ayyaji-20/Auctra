# Deploy runbook: backend rewrite + admin UI refactor

Ships together:

| Repo | Branch | Commit |
|---|---|---|
| auctra-api | `refactored-branch` | `c72aba8` |
| auctra-admin-ui | `refactored-ui` | `5055f73` |

The API and the admin UI **must go out together and roll back together**. The API no longer has
`GET /operations/properties` and `GET /operations/auctions`, which older admin UIs (for example
staging `14246531`) call for the sidebar, dashboard and both list pages.

Plan a 30–45 minute window. Commands assume the VM checkouts live at `~/auctra-api` and
`~/auctra-admin-ui`; adjust paths to match. `PROD="docker compose -f docker-compose.prod.yml"`.

> Never run `docker compose down -v`, `npm run docker:down:volumes` or `docker volume prune` on
> the VM: they delete the Postgres and Elasticsearch volumes.

---

## 1. Before the window

1. **Record what is running now** (needed for rollback):
   ```bash
   cd ~/auctra-api && git rev-parse HEAD && docker compose ls && docker ps --format '{{.Names}} {{.Image}}'
   cd ~/auctra-admin-ui && git rev-parse HEAD
   ```
2. **See which migrations the VM database already has:**
   ```bash
   cd ~/auctra-api
   docker compose exec -T postgres psql -U auctra -d auctra -c \
     "select migration_name from _prisma_migrations where finished_at is not null order by 1 desc limit 6"
   ```
   Expected new ones (vs `feat/active-auction`): `20261029100000_add_approval_signoffs`,
   `20261029110000_add_review_case_approval_record` (both additive).
   **Stop and check first** if `20261028100000_drop_review_case_subjects_archive` is also pending:
   it drops the old `review_case_subjects` table, whose data moved into `review_cases` on
   2026-10-26. It is only safe if that earlier migration has already run.
3. **Environment (`~/auctra-api/.env`)**, new or worth re-checking:
   - `TRUST_PROXY` (new, optional): the address the API sees for the admin UI's requests, so
     per-operator login rate limits use the real client IP. Without it every operator shares one
     bucket (same as today, not a regression). Find it in the API log (`remoteAddress` of UI
     requests) after start, then set it and restart the API.
   - `ELASTICSEARCH_CATALOGUE_INDEX` is no longer read; it can be removed.
   - Unchanged but enforced when `NODE_ENV=production`: `JWT_SECRET`, `NEWSLETTER_TRIGGER_SECRET`,
     `FRONTEND_URL`, `API_PUBLIC_URL`, and no localhost/LocalStack endpoints.
4. **Scraper contract pin (known, not a blocker).** The contract files are unchanged by this
   release (regenerating them gives no diff; checksum `dafc6986…`, same as `feat/active-auction`).
   The scrapers still pin `77834cf8…` from before the 2026-10-24 auction-enrichment change, so
   `npm run contracts:joint` stops at the pin check. The API never compares that checksum at
   runtime, so ingestion is unaffected; the scraper team should update their pin
   (`npm run contracts:print-pin`) separately.
5. **Rehearse on a copy (recommended).** Restore last night's dump into a scratch database and run
   steps 3.3–3.5 against it, so the backfill and repair counts are known before the real run.

## 2. Freeze and back up

1. Pause the scrapers' schedule (ingestion calls would fail while the API is down).
2. Stop the admin UI process.
3. Stop the API and workers, keeping the databases up:
   ```bash
   cd ~/auctra-api
   docker compose stop api log-shipper newsletter-processing-worker newsletter-email-worker
   ```
   (Use `-f docker-compose.prod.yml` if the VM already runs the prod file.)
4. **Back up Postgres** and copy the file off the VM:
   ```bash
   docker compose exec -T postgres pg_dump -U auctra -d auctra -Fc > ~/backup-$(date +%F-%H%M).dump
   ls -lh ~/backup-*.dump
   ```
   Elasticsearch needs no backup: every index is rebuilt from Postgres.

## 3. API

1. Check out and build:
   ```bash
   cd ~/auctra-api && git fetch && git checkout refactored-branch && git reset --hard c72aba8
   $PROD build
   ```
   `docker-compose.prod.yml` uses the same project name and volumes as `docker-compose.yml`, so
   data carries over. Run only one of the two files from now on.
2. List what will run, then apply:
   ```bash
   $PROD run --rm migrate npx prisma migrate status
   $PROD run --rm migrate
   ```
3. Copy approval history into the new tables. Dry run first, then the real run; safe to re-run:
   ```bash
   $PROD run --rm tools npm run backfill:signoffs -- --dry-run
   $PROD run --rm tools npm run backfill:signoffs
   ```
4. Restore documents that were hidden on the wrong listing (a fixed bug). Dry run, then real:
   ```bash
   $PROD run --rm tools npm run repair:hidden-documents -- --dry-run
   $PROD run --rm tools npm run repair:hidden-documents
   ```
5. Start the API and the log shipper (add `--profile newsletter` if the newsletter workers run):
   ```bash
   $PROD up -d
   $PROD ps
   curl -sf http://127.0.0.1:3000/healthz
   ```
6. Rebuild the search indexes so every document is written by the new code (the lists keep
   working while these run):
   ```bash
   $PROD run --rm tools npm run index:review-cases
   $PROD run --rm tools npm run index:workflow
   ```
   Public property search reads Postgres directly (migrations `20261116180000_public_search_postgres`
   and `20261117100000_public_search_text_column`), so it has no index to rebuild. The database user
   must be allowed to run `CREATE EXTENSION pg_trgm`. The old `auctra-properties` Elasticsearch index
   is no longer read or written; `npm run es:reset` deletes it, or delete it by hand.

## 4. Admin UI

```bash
cd ~/auctra-admin-ui && git fetch && git checkout refactored-ui && git reset --hard 5055f73
npm ci && npm run build
```
Check `.env` has `NEXT_PUBLIC_API_URL` pointing at the API, then start it the way the VM runs it
(`npm run start` serves on port 80). Make the reverse proxy in front of the UI send `X-Real-IP`.

## 5. Smoke test

Sign in as an operator, then:

- Dashboard: counts, "Review first" table and "Queue by source" load.
- Review queue: list, filters (desktop and phone width), open a case, save a field.
- Properties and Auctions: tabs with counts, filters, paging, a detail page.
- An approver opens a case awaiting approval; the paired wizard shows both steps.
- Publish menu on a ready property opens (cancel without publishing).
- Public site search returns results.
- Scrapers: unpause and watch one run complete (`docker compose logs -f api`).
- Logs: after the next ship interval, files appear under `app-logs/` in S3.

## 6. After the window

- Keep the old `operations_catalogue` Elasticsearch index for the rollback window (about a week);
  don't run `npm run es:reset` in that time, it deletes it. Then delete that exact index (`operations_catalogue_workflow` is still in use):
  `curl -X DELETE http://127.0.0.1:9200/operations_catalogue`
- Remove `/etc/default/zramswap` on the VM if it is still there.

## Rollback

The migrations in this release only add tables and columns, so the previous code still runs on
the migrated database; no restore is needed for a code rollback.

1. Stop the new API and UI.
2. Check out the commits recorded in step 1.1 in **both** repos, rebuild and start them the way
   they ran before.
3. Refresh the old catalogue index the old code reads: `npm run sync:catalogue` (old script).
4. Only restore the step 2.4 dump if data is damaged; that loses everything written since the
   deploy.
