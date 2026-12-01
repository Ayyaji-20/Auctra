# Scraper data → approval → publication

> **Partly out of date (checked 2026-10-29).** File names predate the refactor, and approval is
> described through the legacy `/submit` + `/decisions` routes; cases with an auction now go through
> the paired approval workspace, and approval proof lives in `approval_signoffs`,
> `retained_approvals` and `review_cases.approval_record`. The intake and observation rules still
> hold. For current behaviour use [`architecture_guide.md`](./architecture_guide.md) §4 and
> [`PAIRED_APPROVAL_FLOW.md`](./PAIRED_APPROVAL_FLOW.md).


Start-to-end map, including the review index and newsletter: [END_TO_END_FLOW.md](./END_TO_END_FLOW.md). For **scenario coverage matrices** (same source / different source), **full enum reference**, and **route-to-service code map**, see END_TO_END_FLOW **§5–§9**.

One-page reference for demos: **what BaankNet scrapers send**, **what the API stores**, and **how a listing becomes public**.

Contract version: **`1.0`**. Authoritative schema: `auctra-api/src/modules/ingestion/contracts/v1/record.ts`.

---

## 1. End-to-end flow (simple)

```mermaid
flowchart LR
  subgraph Scraper
    A[Discover listings] --> B[Upload assets to S3]
    B --> C[Submit batches]
    C --> D[Complete run]
  end

  subgraph API ingest
    C --> E[Candidate VALID / INVALID]
    E --> F[DRAFT + Review case OPEN]
  end

  subgraph Operator
    F --> G[Send for Approval]
    G --> H[PENDING_APPROVAL + Legal/Bank then Finance]
    H --> I[Steward yes creates DRAFT catalogue row]
    I --> J[Later levels then final approve]
    J --> K[Optional: approve public documents]
    K --> L[Publish property]
  end

  subgraph Public
    L --> M[Property ACTIVE]
    M --> N[Public list / detail APIs]
    M --> O[Search index updated]
  end
```

### Status at each step

| Step                               | What changes                                        | Visible to public?             |
| ---------------------------------- | --------------------------------------------------- | ------------------------------ |
| Batch accepted (`VALID`)           | Ingestion candidate stored                          | No                             |
| Review queue                       | `DRAFT`, review case `OPEN`                         | No                             |
| Send for Approval                  | Candidate `PENDING_APPROVAL`; case still `OPEN`     | No                             |
| Lower approval level approved      | Next level unblocked; no catalogue rows yet         | No                             |
| Last required approval step        | Case `APPROVED`; catalogue rows created (`properties.status = DRAFT`) | No             |
| Document review (`isPublic: true`) | `property_documents.reviewStatus = APPROVED`        | No (until publish)             |
| Publish                            | `properties.status = ACTIVE`                        | **Yes** — list, detail, search |
| Unpublish                          | Back to `DRAFT`; search doc removed                 | No                             |

**Important:** batch acceptance ≠ approved ≠ published. Three separate gates.

---

## 2. What the scraper sends

Each batch contains `records[]`. One record = one BaankNet listing observation.

### 2.1 Record envelope (required)

| Field                | Example                | Notes                                         |
| -------------------- | ---------------------- | --------------------------------------------- |
| `recordKey`          | `BAANKNET:293156`      | Stable key `{SOURCE}:{sourceRecordId}`        |
| `sourceRecordId`     | `293156`               | Required when `identity.strategy = SOURCE_ID` |
| `sourcePropertyId`   | `UBINBLRBLS3654`       | Optional bank property id                     |
| `sourceUrl`          | `https://…`            | Canonical listing URL                         |
| `observedAt`         | `2026-09-10T05:30:00Z` | UTC ISO timestamp                             |
| `identity.strategy`  | `SOURCE_ID`            | Or `FINGERPRINT` (with fingerprint fields)    |
| `hashes.listingHash` | 64-char hex            | Change detection                              |
| `hashes.auctionHash` | 64-char hex            | Change detection                              |
| `hashes.hashVersion` | `1`                    | Hash algorithm version                        |

### 2.2 Property (required core + optional enrichment)

**Required for a valid record**

| Field                      | Rule                                                                       |
| -------------------------- | -------------------------------------------------------------------------- |
| `property.propertyType`    | One of: `RESIDENTIAL`, `COMMERCIAL`, `INDUSTRIAL`, `AGRICULTURAL`, `OTHER` |
| `property.address.line1`   | Non-empty string                                                           |
| `property.address.city`    | Non-empty string                                                           |
| `property.address.state`   | Non-empty string                                                           |
| `property.address.country` | 2-letter code (default `IN`)                                               |

**Optional (sent when BaankNet has evidence — stored on catalogue after approval)**

| Field                                                             | Max / type                                                    |
| ----------------------------------------------------------------- | ------------------------------------------------------------- |
| `subType`                                                         | string, 80 chars — e.g. `Plot`, `Industrial Plot`             |
| `title`, `description`                                            | title 500 chars                                               |
| `possessionStatus`                                                | 120 chars — e.g. `Physical`, `Symbolic`                       |
| `ownershipType`, `titleDeedType`                                  | 80 / 120 chars                                                |
| `address.locality`, `address.district`, `address.postalCode`      |                                                               |
| `area`, `builtUpArea`, `carpetArea`                               | `{ value, unit }` — units: `SQ_FT`, `SQ_M`, `SQ_YARD`, `ACRE`, `HECTARE`, `CENT`, `DECIMAL`, `GUNTHA`, `KANAL`, `MARLA`, `BIGHA` |
| `latitude`, `longitude`                                           | strings                                                       |
| `nearestLandmark`, `facing`, `furnishing`, `floor`, `totalFloors` |                                                               |
| `rooms`, `bathrooms`, `carParking`, `unitsOnFloor`                | integers                                                      |
| `amenities`                                                       | up to 50 strings                                              |
| `projectName`, `developerName`, `highlights`                      |                                                               |
| `waterAvailability`, `electricityStatus`, `ageOfConstruction`     |                                                               |
| `symbolicPossessionOn`, `physicalPossessionOn`                    | `YYYY-MM-DD`                                                  |
| `isCorner`                                                        | boolean                                                       |

BaankNet internal mapper uses finer types (`LAND_PLOT`, `RESIDENTIAL_APARTMENT`, …) and **maps to wire enums** before submit (e.g. plot → `OTHER`, apartment → `RESIDENTIAL`).

### 2.3 Auction (required core + optional enrichment)

**Required**

| Field                     | Rule                                                |
| ------------------------- | --------------------------------------------------- |
| `auction.bankName`        | Non-empty                                           |
| `auction.reservePrice`    | `{ amount: "decimal string", currency: "INR" }`     |
| `auction.auctionStartsAt` | UTC ISO timestamp                                   |
| `auction.status`          | `DRAFT`, `SCHEDULED`, `OPEN`, `CLOSED`, `CANCELLED` |

**Optional**

| Field                                               | Notes                               |
| --------------------------------------------------- | ----------------------------------- |
| `bankBranch`, `bankAddress`, `branchIfsc`           |                                     |
| `emdAmount`, `emdStartsAt`, `emdDeadlineAt`         |                                     |
| `auctionEndsAt`, `inspectionAt`, `inspectionEndsAt` |                                     |
| `legalAction`                                       |                                     |
| `sourceAuctionId`                                   | Stored internally; **never public** |

### 2.4 Documents & snapshot (optional)

**Documents** — metadata only; bytes uploaded separately via asset API.

Mint `POST /api/v1/ingestion/assets/uploadUrl` returns `uploadRequired`. If `false`, the file already exists (same listing filename + checksum + size): skip PUT and skip complete. If `true`, PUT then complete. S3 keys are `ingestion/{sourceCode}/{recordKeySlug}/{photos|documents|snapshots}/{filename}` — `crawlRunId` is not in the path. Same filename with a new checksum overwrites that object.

| Field                                                        | Notes                                |
| ------------------------------------------------------------ | ------------------------------------ |
| `documentType`                                               | e.g. `PHOTO`, `NOTICE`, `OTHER`      |
| `originalFilename`, `mimeType`, `byteSize`, `checksumSha256` |                                      |
| `storageBucket`, `storageKey`                                | After S3 upload + complete           |
| `isPrimary`                                                  | Preferred list thumbnail when public |

**Source snapshot** (optional) — raw JSON evidence; **never exposed on public APIs**.

```json
"sourceSnapshot": {
  "storageBucket": "…",
  "storageKey": "…",
  "checksumSha256": "…",
  "byteSize": 12345,
  "mimeType": "application/json",
  "originalFilename": "source-snapshot.json"
}
```

### 2.5 Minimal valid example (BaankNet)

```json
{
  "recordKey": "BAANKNET:293156",
  "sourceRecordId": "293156",
  "sourcePropertyId": "UBINBLRBLS3654",
  "sourceUrl": "https://www.baanknet.com/…",
  "observedAt": "2026-09-10T05:30:00Z",
  "identity": { "strategy": "SOURCE_ID" },
  "hashes": {
    "listingHash": "…64 hex…",
    "auctionHash": "…64 hex…",
    "hashVersion": "1"
  },
  "property": {
    "propertyType": "OTHER",
    "subType": "Plot",
    "title": "UTTARAHALLI",
    "possessionStatus": "Physical",
    "address": {
      "line1": "…",
      "locality": "Uttarahalli",
      "district": "Bengaluru Urban",
      "city": "Bengaluru",
      "state": "Karnataka",
      "postalCode": "560098",
      "country": "IN"
    },
    "area": { "value": "1000.00", "unit": "SQ_FT" }
  },
  "auction": {
    "bankName": "Union Bank of India",
    "reservePrice": { "amount": "6300000.00", "currency": "INR" },
    "auctionStartsAt": "2026-09-10T06:30:00Z",
    "status": "SCHEDULED"
  },
  "documents": [
    {
      "documentType": "PHOTO",
      "originalFilename": "front.jpg",
      "mimeType": "image/jpeg",
      "byteSize": 245000,
      "checksumSha256": "…",
      "storageBucket": "auctra-storage",
      "storageKey": "ingestion/…/front.jpg",
      "isPrimary": true
    }
  ]
}
```

---

## 3. Operator flow (approval & publication)

### 3.1 Primary path (ingested BaankNet data)

Data Entry prepares a `DRAFT` case, then **Send for Approval**. Approvers decide steps; the Property is written only on the last required yes.

```
1. GET  /api/v1/operations/reviewCases?status=OPEN
2. GET  /api/v1/operations/reviewCases/:id          ← inspect merged draft
3. POST /api/v1/operations/reviewCases/:id/submit
        { "version": N }
4. GET  /api/v1/operations/reviewCases?inbox=approval
5. POST /api/v1/operations/reviewCases/:id/decisions
        { "version": N, "decision": "APPROVE", "reasonCode": "DATA_REVIEWED" }
```

Seeded approval workflow: level 1 Legal + Bank in parallel, then level 2 Finance. Finance's yes writes the catalogue. `REQUEST_CHANGES` (with `reasonNote`) returns the candidate to `DRAFT` and restarts all steps. `REJECT` is terminal.

**Result after last yes:** candidate `APPROVED`; property `DRAFT`; source listing `ACTIVE`; auction row; document rows reviewed in the same transaction (`APPROVED`). Photos are public unless overridden; PDFs/other types stay private unless checked.

Optional correction before submit:

```
PATCH /api/v1/operations/candidates/:id
PATCH /api/v1/operations/reviewCases/:id/draft
```

Edits return `409 REVIEW_CASE_APPROVAL_IN_PROGRESS` while the candidate is `PENDING_APPROVAL`.

### 3.2 Documents (preview on review, flags on approve)

GET candidate or review-case detail returns persistable files as `documents` with signed preview URLs (`url`), `checksumSha256`, and `defaultIsPublic`. Storage keys are never returned.

On approve, optional `documents: [{ checksumSha256, isPublic }]`:

- Omitted checksums: **PHOTO** → public, everything else → private
- Provided entries override those checksums
- Unknown or duplicate checksums → `400 INVALID_REQUEST_BODY`
- Reviewed files are stored as `reviewStatus = APPROVED` with the chosen `isPublic`

```
POST /api/v1/operations/reviewCases/:id/decisions
{
  "version": N,
  "decision": "APPROVE",
  "reasonCode": "DATA_REVIEWED",
  "documents": [{ "checksumSha256": "…", "isPublic": false }]
}
```

`PATCH /api/v1/operations/property-documents/:id/review` remains for later changes after listing approval.

Publish succeeds without public docs, but **list cards have no thumbnail** and **detail has no photo URLs**.

### 3.3 Publish (make live)

Requires permission `property:publish`.

```
POST /api/v1/operations/properties/:propertyId/publication
{ "action": "PUBLISH", "version": <Property.version> }
```

**Publish checks:** `DRAFT` status, required address/city/state/title/type, at least one `ACTIVE` listing, valid auction, no public doc left unapproved.

**Result:** `properties.status = ACTIVE` → public APIs + search index.

### 3.4 Verify public

```
GET /api/v1/public/properties
GET /api/v1/public/properties/:publicId
```

The public list reads PostgreSQL directly: a property is listed when it is `ACTIVE` and has a `current_auction_id` (set by the auctions trigger). There is no search index to repair.

---

## 4. What the public site shows (after publish)

| Shown publicly                               | Not shown                               |
| -------------------------------------------- | --------------------------------------- |
| Title, address, city, state, type, subtype   | Internal IDs, batch/run IDs, hashes     |
| Areas, rooms, amenities, possession (detail) | S3 keys, raw snapshots                  |
| Auction dates, reserve price, bank name      | Borrower / contact PII                  |
| Approved public photos & docs (signed URLs)  | Rejected or non-public documents        |
| Source name + listing URL                    | `sourceAuctionId`, internal Banknet ids |

Full policy: [PUBLIC_PROPERTY_FIELDS.md](./PUBLIC_PROPERTY_FIELDS.md).

---

## 5. Scraper run metadata (not in each record)

Run start (`POST /api/v1/ingestion/runs`):

| Field         | Values                                                                           |
| ------------- | -------------------------------------------------------------------------------- |
| `mode`        | `DEVELOPMENT` (capped POC), `TARGETED` (full filter scope), `INVENTORY` (full crawl; on complete, unseen listings in scope become `STALE_CANDIDATE`) |
| `scope`       | e.g. `{ "city": "Bengaluru", "bank": "Union Bank" }`                             |
| `clientRunId` | Scraper-owned resume id                                                          |

Run complete (`POST …/complete`):

| Field                  | Meaning                                         |
| ---------------------- | ----------------------------------------------- |
| `discoveredCount`      | Listings found                                  |
| `submittedRecordCount` | Records sent                                    |
| `isComplete`           | `true` only when full scoped inventory finished |

**Acceptance rule:** `discoveredCount` should match `submittedRecordCount` for a trustworthy inventory run.

---

## 6. Related docs

| Doc                                                      | Purpose                              |
| -------------------------------------------------------- | ------------------------------------ |
| [PUBLICATION.md](./PUBLICATION.md)                       | Publish / unpublish / archive        |
| [PUBLIC_DISCOVERY.md](./PUBLIC_DISCOVERY.md)             | Public list & detail APIs            |
| [PUBLIC_PROPERTY_FIELDS.md](./PUBLIC_PROPERTY_FIELDS.md) | Field-level public vs private        |
| `auctra-scrapers/docs/INGESTION_CONTRACT_V1.md`          | Full wire contract + batch lifecycle |
