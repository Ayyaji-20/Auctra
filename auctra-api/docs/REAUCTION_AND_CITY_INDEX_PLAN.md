# Re-auction rounds and indexed city lookups: plan

Status: proposal, not yet implemented.

Two independent parts. Each step is one reviewable commit with tests, and `npm run verify` must pass after every step. Part A is smaller and makes duplicate hints scale. Part B keeps auction history.

---

## Part A: indexed city lookups for duplicate hints

### Problem

Hint lookups narrow by city in two ways, and neither can use an index:

- **Open cases:** `string_contains` on the candidates' JSON city.
- **Properties:** case-insensitive `city = any alias`.

Every review-case write scans for rows in that city. This stays cheap with hundreds of rows but slows down with many thousands.

### Design

Add a stored `canonical_city` column, computed with `canonicalCity()`, to the two tables that are searched. Lookups then become a plain indexed equality.

| Table          | Column                             | Index                                  | Written by                                                                                                      |
| -------------- | ---------------------------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `properties`   | `canonical_city varchar(500) null` | `(canonical_city, updated_at)`         | `propertyFieldsFromRecord` (approval), next to `propertyFingerprint`                                            |
| `review_cases` | `canonical_city varchar(500) null` | `(status, canonical_city, updated_at)` | Intake (`createOpenReviewCase`); refreshed by search sync when the effective city changes (corrections, merges) |

Property city only changes through approvals, so no other writers are needed.

### Steps

**A1. Migration and writes.**

- Add both columns and indexes.
- Fill `canonical_city` on property create/update and on review-case create.
- Search sync updates the column when it differs, in the same way as `hasPossibleDuplicate`.

No reads change yet.

**A2. Reads and backfill.**

- `findPossiblePropertyMatches` filters `canonicalCity = canonicalCity(input)`.
- `findOpenReviewCasesForHint` filters `canonicalCity = …` instead of the JSON search.
- Remove `cityQueryValues`, which is no longer needed because aliases are resolved before storing.
- Extend `npm run fingerprints:recompute` to also fill `canonical_city` on properties and open cases.

The script must be re-run whenever the alias table changes.

**Rollout:** migrate, then deploy, then run `fingerprints:recompute`, then `index:review-cases`. Until the script runs, rows with a null city are left out of the city pool; exact-key matches still work.

### Cost after the change

Per review-case write:

- one indexed exact-key lookup and one indexed city lookup (`LIMIT 50`) for properties;
- the same two lookups for open cases;
- at most about 110 rows scored in memory.

This is flat no matter how large the tables get.

---

## Part B: re-auction rounds

### Problem

`findOrCreateAuctionForListing` always updates the latest auction of a source listing. When the same listing is re-auctioned, the new date and price **overwrite** the previous round. The reviewer sees ordinary field diffs and nothing says "re-auction".

When a portal issues a new listing ID for the re-auction, history is already kept. The new listing joins the property through duplicate matching and gets its own auction row. That path is unchanged.

### What is compared

Only the incoming `auction` block against the **latest auction of the same source listing**: one indexed lookup on `auctions.source_listing_id`. "Over" means the latest auction's end date (or its start date, if there is no end date) is before the record's `observedAt`, or its status is `CLOSED` or `CANCELLED`.

| #   | Condition                                             | Result         |
| --- | ----------------------------------------------------- | -------------- |
| 1   | Both have `sourceAuctionId` and they differ           | `NEW_ROUND`    |
| 2   | Both have `sourceAuctionId` and they are equal        | `SAME_AUCTION` |
| 3   | Start date differs and the latest auction is over     | `NEW_ROUND`    |
| 4   | Start date differs and the latest auction is not over | `POSTPONED`    |
| 5   | Otherwise (price only, corrections, contacts)         | `SAME_AUCTION` |
| —   | No previous auction                                   | `FIRST`        |

A price change alone never makes a new round, because it cannot be told apart from a correction or a pre-auction reduction.

### Steps

**B1. Classifier (pure).** Add `src/modules/catalogue/auctionRounds.ts` with:

```ts
classifyAuctionChange(latest, incoming, observedAt) → {
  kind,
  from: { startsAt, reservePrice } | null,
  to: { startsAt, reservePrice }
}
```

Table-driven unit tests cover every row above, plus missing dates and IDs. No behaviour changes yet.

**B2. Keep rounds on approval.**

- `findOrCreateAuctionForListing`:
  - `NEW_ROUND`: create a new `Auction` row on the same listing and property.
  - Otherwise: update in place, as today.
- `findLatestAuctionBySourceListingId` orders by `createdAt desc` instead of `updatedAt desc`. Otherwise an edit to an old round would make it look like the latest.
- Direct property edits (`propertyEdit.service.ts`) update the current round, chosen with `selectCurrentAuction`, instead of `auctions[0]`.
- Earlier rounds keep their status. It changes only when a scraper reports it, as today.

This is a behaviour change: a re-auctioned listing gets a new auction row instead of overwriting the old one. The public page already shows the newest publishable round through `selectCurrentAuction`.

**B3. Label for reviewers.**

- Review-case detail and candidate detail gain an optional `auctionChange` field (`kind`, `from`, `to`), computed when the response is built from the catalogue context that already loads the latest auction. No extra query.
- This is additive; the Admin UI can show for example "Re-auction: 12 Jan → 10 Apr, ₹50L → ₹45L". Admin UI work is separate.

**B4. Docs.** Add the rules to `DUPLICATE_MATCHING.md`, or a short `AUCTION_ROUNDS.md`, and update the approval section of `PUBLICATION.md`.

### Cost

One indexed lookup per record, which already happens today at approval and detail time. Storage grows by one row per round, and a property rarely has more than a few rounds.

---

## Do-not-break

- **Scraper contract:** unchanged. `sourceAuctionId` is already sent.
- **Admin UI:** existing response fields are unchanged; `auctionChange` is a new field. Catalogue auction lists will show older rounds as separate rows, which is the intended history.
- **Public API:** still exposes one current auction per property.

## Open points

- **Old round status.** Should a previous round still marked `SCHEDULED` or `OPEN` be closed automatically when a new round arrives? The plan leaves it alone, which matches today's rule that only scrapers change auction status.
- **Daily closing job.** A job that marks past-dated `SCHEDULED`/`OPEN` auctions `CLOSED` is not part of this plan.
- **Queue badge.** A "Re-auction" badge in the review queue would need a new search field and a reindex. Showing it on detail pages first is enough.
