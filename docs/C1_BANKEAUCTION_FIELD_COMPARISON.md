# C1 Bankeauctions vs BAANKNET: fields and normalisation

Status: report, 17 Oct 2026. It compares what each scraper sends to Auctra, and lists what C1 must normalise.

Sources:
- BAANKNET: `scrapers/sources/baank_net/mapping/record.py`.
- C1: `scrapers/sources/c1_bankeauction/mapping.py`.
- Auctra's approval rules: `auctra-api` `src/modules/catalogue/catalogueCompleteness.ts`.
- Sample: the 19 property rows in `tests/fixtures/c1_bankeauction/`.

## Summary

- **C1 records would all arrive with 2 blocking issues today:** no **state** and no **address line 1**. Auctra won't approve a record without them, so a steward would have to type both for every C1 listing. These are the two must-fix gaps.
- **C1 has much less structured data than BAANKNET.** BAANKNET's API returns about 60 separate fields. C1 has 12 list columns and about 30 detail labels, and most property facts (address, area, state, PIN) are buried in one free-text description.
- **C1 has some things BAANKNET often lacks:** a full description, the branch, offer and auction times, and the NIT link.

## 1. What Auctra needs to approve a record

These are from `collectMaterializationIssues` in the API. A missing one shows as "blocking" in the review queue.

| Required to approve | BAANKNET | C1 today | C1 fix |
|---|---|---|---|
| `property.propertyType` | ✅ mapped from its type IDs | ✅ from the sub category keywords | — |
| `property.address.line1` | ✅ `propertyAddress` | ❌ **missing** | Derive from the description (§3.2) |
| `property.address.city` | ✅ | ✅ `city_name` | Normalise the casing (§3.5) |
| `property.address.state` | ✅ state name, mapped | ❌ **missing** | Crawl by state (§3.1) |
| `auction.reservePrice` | ✅ | ✅ list column | — |
| `auction.status` SCHEDULED/OPEN/CLOSED | ✅ | ✅ the serializer sets SCHEDULED when a start time exists | — |
| `auction.auctionStartsAt` | ✅ | ✅ from the detail page | — |

## 2. Field-by-field comparison

✅ = filled · ⚠️ = partly or in text only · ❌ = not available from the source

### Identity and links

| Field | BAANKNET | C1 |
|---|---|---|
| `external_id` (record key) | ✅ property detail ID → `BAANKNET:<id>` | ✅ event number → `C1BANKEAUCTION:<id>` |
| `external_property_id` | ✅ `propertyUniqueId` / `bankPropertyId` | ✅ `productID` |
| `source_url` | ✅ public detail URL | ✅ canonical slug URL |
| `source_auction_id` | ✅ `auctionId` | ❌ not set. **Could be** the event number |
| `source_auction_status`, `is_auction_available` | ✅ | ❌ not set. Every row comes from the *live* list, so `is_auction_available = True` is safe |

### Bank

| Field | BAANKNET | C1 |
|---|---|---|
| `bank_name` | ✅ | ✅ |
| `bank_branch` | ✅ `branch` | ✅ "Event Branch" |
| `bank_address` | ✅ | ❌ |
| `branch_ifsc` | ✅ | ❌. The detail page's IFSC is the **EMD deposit account's**, often `DD`, not the branch's. Not mapped |

### Auction

| Field | BAANKNET | C1 |
|---|---|---|
| `reserve_price` | ✅ | ✅ |
| `emd_amount` | ✅ | ✅ |
| `auction_start_at` / `auction_end_at` | ✅ | ✅ detail page, IST → UTC |
| `emd_deadline_at` | ✅ | ✅ "Offer Submission Last Date" |
| `emd_starts_at` | ✅ | ❌ |
| `inspection_at` / `inspection_ends_at` | ✅ | ⚠️ labels exist, usually "Not available" |
| `legal_action` | ✅ | ✅ "SARFAESI" / "OTHERS" |
| `indicative_market_value` | ✅ | ❌ |
| `possession_status` | ✅ | ⚠️ sometimes in the description ("POSSESSION STATUS-PHYSICAL POSSESSION") |
| `contact_name` / `contact_phone` | ✅ | ❌ not on the public page |
| `asset_class` | ✅ | ✅ `PROPERTY`, or `VEHICLE` / `MACHINERY` for purely movable listings |

### Property

| Field | BAANKNET | C1 |
|---|---|---|
| `property_type`, `sub_type` | ✅ | ✅ |
| `title` | ✅ `propertyHeading` | ❌ **none.** The UI falls back to the record key. Generate one (§3.3) |
| `description` | ✅ | ✅ full text, line breaks kept |
| `address.line1` | ✅ | ❌ (§3.2) |
| `address.city` | ✅ | ✅ |
| `address.state` | ✅ | ❌ (§3.1) |
| `address.postal_code` | ✅ | ⚠️ in the text for 2 of 19 |
| `address.locality`, `district` | ✅ | ⚠️ in the text sometimes ("District: Shajapur"), not reliably |
| `area_value` / `area_unit` | ✅ separate fields | ⚠️ in the text for 18 of 19, but often with 2–3 values (§3.4) |
| `built_up_area`, `carpet_area` | ✅ | ⚠️ in the text sometimes ("Built up Area 750 Sq. Ft.") |
| `borrower_name` | ✅ | ✅ "Borrower's Name" |
| `owner_name`, `borrower_address`, `guarantor_*` | ✅ | ❌ (owners sometimes appear in the text only) |
| `ownership_type`, `title_deed_type` | ✅ | ❌ |
| latitude/longitude, facing, floor, rooms, bathrooms, parking, amenities, project/developer, age, water, electricity, possession dates | ✅ (when the bank fills them) | ❌ |
| `images` | ✅ photos | ❌ no property photos on C1 |

### Documents

| | BAANKNET | C1 |
|---|---|---|
| Sale notice | ✅ downloaded and uploaded | ⚠️ **link only**: the file is refused outside the site's own page (pending Baliga) |
| Photos | ✅ | ❌ |

## 3. Normalisation C1 needs

In priority order. P1 removes the blocking issues.

### 3.1 State (P1, blocking)

There is no state column. Options:

| Option | Coverage | Cost |
|---|---|---|
| **A. Crawl by state.** Loop over the 36 state IDs (the `state` filter). Every row in a state's results gets that state. Inside a state with more than 1,000 auctions, use the price split | **All rows with a state.** On 16 Oct the state totals were 1,267 of 1,268 | About the same number of list requests as now |
| B. Find the state name in the description | 12 of 19 in the sample (≈63%); misses abbreviations like "(Raj.)", "(M.P.)" | No extra requests |
| C. Look up the state from the city | Needs a city → state table, and cities repeat across states | A dataset to maintain |

**Recommended: A, with B as a fallback** for the few auctions with no state. These are found by comparing the state totals with the overall total; to fetch them, run the price split once more over all states and keep only IDs not already seen. This changes the crawl plan (section 2 of the plan): **state first, price split inside a state only when it's over 1,000**. Coverage stays proven by the sum check.

The state is sent as the **state name**, mapped the same way BAANKNET does. The site's state IDs come from the homepage `#state` select (e.g. `1` → Andhra Pradesh).

### 3.2 Address line 1 (P1, blocking)

The description *is* the address, plus boundaries, survey numbers and notes, often several hundred characters long.

**Proposal:** set `line1` to the description, cut before the first boundary section (`Bounded`, `Boundaries`, `butted and bounded`, `North:`, `East -`…), with whitespace collapsed and a limit of about 300 characters. Keep the full description in `description`.

Example (event 241942):
> `ALL THAT PIECE AND PARCEL OF COMMERCIAL SHOP NO 203, PANMAN HOUSE LADY PALACE, CITY SURVEY WARD NO 3/A SHEET NO 109, CITY SURVEY NO 6952 TO 6958, BHAVNAGAR, GUJARAT 364005`

It's not a perfect postal address, but it removes the blocker. The steward can tidy it during review, the same as for BAANKNET's long `propertyAddress` values.

For multi-lot events (e.g. 241347), use the first line ("45 Properties of Shajapur").

### 3.3 Title (P2)

C1 has no title. Without one, the review queue shows the record key instead of a name.

**Proposal:** generate `"{sub category} in {city}"`, e.g. "Commercial in Bhavnagar", "Plot in Gwalior". Fix the site's spelling ("Commerical" → "Commercial") and use title case. This is similar in style to BAANKNET titles such as "Individual House for sale in Palakkad".

### 3.4 Area (P2)

| Rule | Example |
|---|---|
| Fill `area_value` / `area_unit` only when the text has **one** area, or the same area in two units | "820 Sq Fts" → 820 SQFT; "2320 Sq.ft. i.e. 215.61 Sq. Meters" → 2320 SQFT |
| A labelled "built up" or "carpet" value → `built_up_area` / `carpet_area` | "Built up Area 750 Sq. Ft." |
| Several different areas → leave empty | 241223: plot 722.41 sq m and flat 370 sq ft |
| Units → `SQFT`, `SQM`, `SQYARD`, `ACRE`, `HECTARE` | "Sq. Yards" → SQYARD; "Sq.Mtr", "Sq. Meters" → SQM |
| Units Auctra has no code for: **cents, decimals**, guntha, bigha | Leave empty for now. 1 cent = 1 decimal = 435.6 sq ft, so they *could* be converted to SQFT. Decide whether that's wanted |

### 3.5 Text clean-up (P2)

| Field | Problem in the sample | Normalise to |
|---|---|---|
| City | `AKOLA`, `sikar`, `KANCHIPURAM`, `BanasKantha` | Title case: "Akola", "Sikar", "Kanchipuram", "Banaskantha" |
| Sub category | "Commerical" (the site's typo) | "Commercial" for display and title; the raw value stays in `sub_type` |
| Bank name | Spelling can differ from BAANKNET's | Leave as-is for now. Matching bank names across sources is a separate task |
| Description | Mixed case, odd spacing, OCR noise ("KNOVVN", "sourn") | Collapse whitespace only. Don't rewrite the text |

### 3.6 Small additions (P3)

| Field | Proposal |
|---|---|
| `source_auction_id` | The event number |
| `is_auction_available` | `True` (the row is from the live list) |
| `possession_status` | Map "PHYSICAL POSSESSION" / "SYMBOLIC POSSESSION" when the description says so |
| `address.postal_code` | A 6-digit PIN only when it directly follows the state name or "PIN" (2 of 19 in the sample). Never any 6-digit number: survey and document numbers would match too |

### Not available from C1

Contact person and phone, bank address, branch IFSC, EMD start date, indicative market value, coordinates, photos, room, floor and amenity details, ownership details. These stay empty; the mapper never guesses them.

## 4. Decisions needed

1. **State:** switch the crawl to *state first, price split inside large states* (recommended), or extract the state from the text only?
2. **Line 1:** OK to derive it from the description as in §3.2?
3. **Title:** OK to generate "{sub category} in {city}"?
4. **Cents/decimals:** convert to SQFT, or leave the area empty?

Once these are agreed, the changes are confined to `mapping.py` (§3.2–3.6) and the crawl plan (§3.1), with tests against the existing fixtures.
