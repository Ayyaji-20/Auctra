# C1 / Bankeauctions fixtures

Captured from https://www.bankeauctions.com/ on 16 Oct 2026 for offline tests. See `docs/C1_BANKEAUCTION_SOURCE.md`.

| File | Request | Notes |
|---|---|---|
| `listing_page.json` | `POST /home/liveAuctionDatatable//?…&state=null&tmpAct=0`, offset 0 | 10 rows, total 1272. Includes multi-lot event 241347 (45 lots in one description) |
| `listing_state_small.json` | same, with `state=11` | 1 row (event 242619); a small single-page state |
| `detail_normal.html` | `GET /immovable-commerical-bhavnagar-240756` | Event 241942: SARFAESI, every field section present, inspection dates `Not available` |
| `detail_multi_lot.html` | `GET /immovable-land-shajapur-240163` | Event 241347: 45 lots inside the description; organisation is also the "borrower" |
| `detail_not_found.html` | `GET /immovable-commerical-bhavnagar-999999999` | HTTP 404 page for an unknown product ID |
| `detail_property_not_found.html` | `GET /property/detail/999999999` (17 Oct) | HTTP **200** with every field blank and dates `01 Jan 1970 05:30` |
| `listing_wide_page1.json` | list, `0`–`10000000000000`, offset 0 (17 Oct) | 10 rows, total 1298. Includes two `Movable` / `Vehicle` rows (242663, 243025) |
| `listing_past_end.json` | same, offset 1010 (17 Oct) | Exactly page 1's event IDs again: the wrap case |

## Sanitisation

- Personal names were replaced:
  - the borrower in `detail_normal.html` → `SAMPLE BORROWER` (NIT ref, title, borrower field);
  - neighbours, owners and a borrower in listing descriptions → `OWNER A`–`OWNER C`, `Owner D`–`Owner N`, `Borrower H`.
  - the vehicle's registration, chassis and engine numbers (event 243025) → `X`s.
- The login-form nonce (`random_number`, 64 hex characters) was replaced with zeros.
- Line endings were normalised from CRLF to LF. Nothing else was changed.
- The site's public support phone number and email are left as they are.

Re-capture by hand only, and sanitise the same way before committing.
