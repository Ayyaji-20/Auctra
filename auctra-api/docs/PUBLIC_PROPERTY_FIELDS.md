# Public property field policy

PostgreSQL contains the reviewed catalogue. Raw source snapshots remain private
evidence in S3 and are never used as a public API response.

## List / search card

`GET /api/v1/public/properties` returns only the compact card:

- public ID, title, address line, locality, city, state, postal/country code
- property type, reserve price, currency, auction start, source label
- thumbnail (approved public photo; prefers `is_primary` when set)

It does not include subtype, areas, rooms, amenities, possession dates, or
auction enrichment.

## Public detail

`GET /api/v1/public/properties/:publicId` may return these reviewed fields.

Property: public ID, asset class, type, subtype, title, description, ownership type, title
deed type, address line, locality, city, district, state, postal/country code,
nearest landmark, coordinates, plot/built-up/carpet area, corner flag, facing,
furnishing, floor, total floors, units on floor, rooms, bathrooms, car parking,
amenities, project name, developer name, age of construction, water
availability, electricity status, highlights, possession status, and symbolic /
physical possession dates, and whether a loan is available.

Auction: public ID, reserve price, EMD amount, currency, auction start/end, EMD
start/deadline, inspection start/end, bank name, branch, bank address, branch
IFSC, authorised officer name and designation, bid increment (and increment during
an extension), extension trigger window and duration, legal action, and status.

Source: safe source name and canonical source URL.

Assets: approved public photos and documents through short-lived signed URLs.
The list thumbnail prefers the photo marked primary.

`surveyNumber`, `unitNumber`, and `noticeDate` exist on PostgreSQL and may
appear as `null` on detail. They are **not** on ingestion contract v1, so
approve-time ingest does not fill them.

## Never public

- Internal database IDs, scraper/run/batch IDs, hashes, review notes, and audit
  actor IDs.
- S3 bucket names, object keys, credentials, or raw source snapshots.
- Owner, borrower, guarantor, and inspection-contact PII stored for ops
  (`ownerName`, `borrowerName`, `borrowerAddress`, `guarantorName`,
  `guarantorAddress`, `contactName`, `contactPhone`) — names, addresses, phone
  numbers, email addresses, or other personal data.
- Loan/NPA values until product and privacy requirements explicitly approve a
  public meaning and display.
- `sourceAuctionId` and other Banknet `*Id` fields. Elasticsearch document
  internals.

## Source handoff

Ingestion contract v1 accepts the optional enrichment set when source evidence
exists: subtype, ownership and title-deed type, locality, district, built-up and
carpet area, coordinates, nearest landmark, `isCorner`, facing, furnishing,
floors, rooms, bathrooms, parking, amenities, project and developer, age of
construction, utilities, highlights, possession status and dates, auction bank
address, branch IFSC, EMD start, inspection end, legal action, `sourceAuctionId`
(stored, never public), and document `isPrimary`.

Scrapers should send those normalized values when evidence exists. Approval
writes them onto named `properties` / `auctions` / `property_documents`
columns. Missing values remain `null` (amenities default to `[]`). Do not copy
schemas into the scraper repo; pin the API contract checksum instead.
