# Duplicate matching

Two listings join one review case only when they are the same portal, or when they share an address key and nothing important contradicts. A scored hint never joins them by itself. It only asks a reviewer to look.

Scraper payloads, same-portal identity, Merge, and Separate are unchanged.

## Address key

`computePropertyFingerprint` is `sha256(v2 | normalized line | canonical city | canonical state)`.

City aliases (`Bangalore` and `Bengaluru`) and state aliases (`KA` and `Karnataka`) collapse before the hash. Property type, postal code, and country are not in the key.

There is no key when the cleaned line has fewer than 8 characters, or has neither a digit nor a word of at least 3 letters. A blank city also skips matching. Those listings open their own case.

Stored keys from the previous hash do not equal this one. After this code is deployed, run `npm run fingerprints:recompute` once. It rewrites `properties.property_fingerprint` and the fingerprint on open review cases, in batches, and it can be run again safely. It does not merge or split cases. Running it before the new code is deployed leaves rows that will not meet new scrapes.

## Auto-attach

Cross-source grouping still requires the exact key.

1. Same portal, by source record id or the scraper's own identity hash.
2. Else the exact address key, at most two catalogue properties and two open cases.
3. One hit joins that case, or opens `CROSS_SOURCE_ENRICHMENT` on that property.
4. Several hits open a new case and set `hasPossibleDuplicate`.
5. No key skips grouping.

Before a single hit is joined, `compareProfiles` runs. `BLOCKED` (a different borrower, owner, guarantor, or plot number, or a location that cannot be the same place) opens a new case instead of joining. That refusal is audited as `REVIEW_CASE_MATCH_BLOCKED`.

## Scored hints

Hints are for the review screen and the possible-duplicates filter. They do not attach a listing.

Each lookup scores the catalogue properties and open cases that share the address key, plus up to 50 more in the same canonical city (any alias of that city), newest first. Catalogue properties are also narrowed to the same postal code, or none, when the listing has one. Property type is not used. Each row is scored with `compareProfiles`:

| Decision       | What the reviewer sees                                                      |
| -------------- | --------------------------------------------------------------------------- |
| `BLOCKED`      | Nothing. Not the same property.                                             |
| `INSUFFICIENT` | Nothing. Too few shared fields.                                             |
| `UNLIKELY`     | Nothing, unless the address key is exact and the comparison is not blocked. |
| `POSSIBLE`     | A hint, `matchType` `POSSIBLE`.                                             |
| `LIKELY`       | A hint, `matchType` `LIKELY`.                                               |

An exact key that is not blocked is `FINGERPRINT_EXACT`. Hints are ordered exact, then likely, then possible, and by score inside each group. Each hint includes `score` and `reasons`.

Search sync recomputes the hints after each case write. A likely or possible hint sets `hasPossibleDuplicate` on the case and on the open cases it points at. That flag does not join the cases.

## Comparison

`compareProfiles` only scores fields both listings have. Missing fields are skipped. Identity (the address line, a shared plot or flat number, or coordinates within 100 metres; more than 1,000 metres apart blocks the match) has to agree before a score can be `LIKELY`. The weights and thresholds live in `src/modules/catalogue/matching/propertyMatch.ts`.
