# Operations catalogue API

Start-to-end map: [END_TO_END_FLOW.md](./END_TO_END_FLOW.md). Code: `src/modules/operations/catalogue/`.

Read-only `GET /api/v1/operations/properties/workflow` and `/auctions/workflow` (lists),
`/properties/summary` and `/auctions/summary` (tab counts and facets), `/:publicId` detail and
`GET /operations/properties/waiting-updates`.

The old `operations_catalogue` index and its `GET /operations/properties` / `/auctions` lists
were retired on 2026-10-29; nothing in the Admin UI used them.

**Workflow lists.** The lists and summaries read finished rows from `operations_catalogue_workflow`
(`ELASTICSEARCH_CATALOGUE_WORKFLOW_INDEX`), so filtering, counts, facets and paging happen in
Elasticsearch. Rows are rebuilt per group (a property with its auctions and review cases, or
a review case without a property) whenever the catalogue or review-case projections sync,
and stored once per audience (with and without review access). Rebuild: `npm run index:workflow`.

**Visibility.** A property is on the catalogue once its latest approval cycle is fully
approved (catalogue rows exist only after final approval), or when it is `ACTIVE`/`ARCHIVED`.

**Permissions.**

- `catalogue:read` (and Super Admin): all lists, details and summaries.
- `property:publish`: the properties workflow list, property detail of catalogue properties,
  and `/properties/summary`.

Detail pages read Postgres. Waiting updates are read from Postgres as well.
