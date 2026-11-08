# C1 Bankeauctions: plan for the next phase

Status: answers from Satyam / Anusha / Baliga added, and checked against live data (21 Oct 2026).
**[Baliga]** = business rule, **[Anusha]** = code design.

## 1. Where we are (updated 8 Nov 2026, branch `refactor/scraper-architecture`)

Done and tested (offline, with fakes):

- **Discovery:** all live auctions, state by state, past the site's 1,000-row limit (price split),
  resumable from C1's own checkpoint after every page.
- **Detail + mapping:** Auctra record `C1BANKEAUCTION:<event no>`; state, title, address and area as
  implemented on 27 Oct.
- **Daemon** (`daemon.py`) and **listener** (`listener.py`) of its own on its own queue
  `auctra-c1-bankeauction-properties`, built on the shared black boxes (not on BaankNet's code;
  section B's "copy or share BaankNet's wiring" question is superseded by the per-source design in
  [ADDING_A_SOURCE.md](ADDING_A_SOURCE.md)).
- **One-shot run:** `run.py c1bankeauction run`, local JSON or `INGESTION_SINK=http`.
- **NIT notices:** download (Referer) → safe unzip → upload each PDF as `NOTICE`, wired into the
  listener and the HTTP one-shot run.
- **Supervisor:** `c1bankeauction: false` in `config/scrapers.yaml`; set to `true` to run it.

Intentionally left as is for now: address, area, PIN, title, deadline and other field mapping
improvements. The first goal is getting all C1 data flowing; the description is sent as is.

Not done yet:

- API registration on staging/production (source, scraper, schedule) and the C1 queue + DLQ;
- the one-off state check, a staging full run, then production.

Operations: [C1_OPERATIONS_RUNBOOK.md](C1_OPERATIONS_RUNBOOK.md).

## 2. What the live data showed (probe of all 36 states, 21 Oct 2026)


| Check                                 | Result                                                                           |
| ------------------------------------- | -------------------------------------------------------------------------------- |
| Live auctions                         | 1,473 at the start, 1,389 an hour later (many auctions close during the day)     |
| Sum of the 36 state counts            | **1,453**: 20 fewer than the total                                               |
| State IDs not in the dropdown (32–34) | 0 auctions                                                                       |
| Biggest state                         | Maharashtra 261, then Gujarat 193 and Tamil Nadu 183. **No state is near 1,000** |
| Descriptions sampled                  | 185, across every state that has auctions                                        |


### What the descriptions look like

- **No common structure.** 59% start with legal boilerplate ("All that piece and parcel of…"). Others start with "LOT NO : 1", a district name, a flat number, or "Gross Weight…".
- **Length:** 48 to 2,275 characters (median 382).
- **Area:**
  - 32% mention no area at all;
  - 36% mention exactly one;
  - 32% mention two or more (plot vs built-up vs undivided share).
- **Area units:** 12 different ones: sq ft, sq m, sq yd, kanal, marla, cents, decimals, satak, acres, hectares, guntha, bigha.
- **How often other details appear:**

  | Detail                  | Share of descriptions |
  | ----------------------- | --------------------- |
  | Boundaries (East/West…) | 64%                   |
  | PIN code                | 34%                   |
  | State name              | 43%                   |

- **Movable categories seen:** gold ornaments ("Gross Weight : 22.78 gram") and vehicles.

---

## A. Data rules **[Baliga]**


| #   | Field                   | Decision / finding                                                                                                                                                                                                                                                                                                                                                                              | Plan                                                                                                                                                                                                                                                                                                                                                                                                    |
| --- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | **State** | **Decided:** crawl by the site's **state filter**. If a state ever has more than 1,000 auctions, use the price split inside that state (existing code). Live check: no state is near 1,000 today (biggest: Maharashtra 261). The states added up to 20 short of the total (1.4%), probably auctions closing during the hour-long probe, but not proven yet. | Crawl state by state, falling back to the price split above 1,000. One-off check (below) to prove that no auction is missing a state. If some are, crawl them without a state filter and leave their state for the steward. |
| A2  | **Address** | **Changed (Baliga, 21 Oct): "the scraper has to do all the work as much as possible."** Rules now pick the address out of the description, **copied word for word**. | `address.py`. Line 1 starts after "known as and situated at" / "situated at" / "address:" (best first), or at the property's own number ("Flat No. 302", "Door No. 19/618-2"), or at the start when there's no legal opening. It ends at measurements, boundaries or legal wording. District ("District X", "X Dist", not sub or registration districts) and PIN (not deed numbers) are found separately. Measured on 179 real descriptions: line 1 90%, district 66%, PIN 35%. Live 5-record run: no record blocked from approval. AI extraction is a later option. |
| A3  | **Title**               | The site has no property title. The page heading "Immovable/Flat/Nashik" is `category / sub category / city`. The detail field "Tender / Event Title" is the **case name** (" Vs "), which contains the borrower's name, so it isn't for the public site.                                                                                                                                       | Generate it from those parts: **"Flat in Nashik, Maharashtra"** (`<sub category> in <City>, <State>`).                                                                                                                                                                                                                                                                                                  |
| A4  | **Area** | **Decided:** filled when the description clearly names it, kept **exactly as written** (value and unit, no conversion). The words around each figure decide what it is: "equivalent to / i.e." is the same area again (the first is kept), "built up / plinth / super" goes to built-up area, "carpet" to carpet area, "undivided share / UDS / out of / original" is the parent land (skipped). Unclear stays empty: several areas in one field, one area in two units ("Acre 2 Guntha 11"), fractions, more than 2 decimals, units the contract doesn't have (satak, ground, kattha, dhur…). | `area.py`. **Contract change (approved):** units `CENT`, `DECIMAL`, `GUNTHA`, `KANAL`, `MARLA`, `BIGHA` added in auctra-api (contract, DB enum + migration, labels, admin UI), with the scraper pin updated. API duplicate matching doesn't compare these units' size, because several vary by state. Measured: area or built-up area for 32% of descriptions. |
| A5  | **Photos**              | None on C1.                                                                                                                                                                                                                                                                                                                                                                                     | Publish without photos (default placeholder).                                                                                                                                                                                                                                                                                                                                                           |
| A6  | **Multi-lot**           | Auctra: **1 property → n auctions**. Live data: most lots are **already separate events** (e.g. Gujarat "LOT NO : 1…7", shops 44–71, each its own event), so one record per event fits. A few events still list several properties in one description.                                                                                                                                          | Keep one record per event. Leave the few multi-property descriptions as they are, for the reviewer.                                                                                                                                                                                                                                                                                                     |
| A7  | **NIT public**          | **Yes.**                                                                                                                                                                                                                                                                                                                                                                                        | Upload as NOTICE (already built).                                                                                                                                                                                                                                                                                                                                                                       |
| A8  | **Gold auctions** | **Decided: skip them.** Some auctions are gold ornaments (Movable / Gold, "Gross Weight : 22.78 gram"). | Mapping returns a skip reason for gold, and it shows in `skipped.json` / the run summary. Vehicles and machinery stay as decided before (VEHICLE / MACHINERY). |


**One-off state check (A1):** do one full crawl without a state filter (price split) and one by state, back to back, then compare event numbers.

- Every event found in the state crawl → crawling by state alone is safe.
- Some events have no state → those get the steward fallback.

It costs one long run (about 5 hours of list pages at 60 s each). We do it once, during the staging test.

---

## B. Service: daemon + worker **[Anusha]**


| #   | Decision                        | Answer                                                                                                     | Plan                                                                                                                                                              |
| --- | ------------------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1  | Queue message                   | Yes, include the list row, keeping only what's needed (as BAANKNET does)                                   | `property_detail_id` = product ID. `listing` = event no., product ID, bank, prices, city, category, sub category, description, bid last date, **state** (from A1) |
| B2  | Thin glue, reuse shared modules | Mostly yes; check for anything BAANKNET-only                                                               | Copy only `daemon.py` / `worker.py` / session glue. Check each shared module (`crawl`, `handoff`, `workers`) as it's used                                         |
| B3  | Number of workers               | 1                                                                                                          | 1 worker                                                                                                                                                          |
| B4  | When a run is complete          | **Same rule as BAANKNET**                                                                                  | Complete only when discovery had no problems and no cap, with the same checkpoint / stale handling                                                                |
| B5  | Failed detail page or mapping   | –                                                                                                          | Skip it and record it in the run summary (as in the local `run` today)                                                                                            |
| B6  | Upload                          | –                                                                                                          | `assets.upload_assets` in the worker                                                                                                                              |
| B7  | CLI + config                    | **Add C1 to `config/scrapers.yaml`**, so `python run.py scrapers` starts it with BAANKNET when set to true | Add `daemon` / `worker` subcommands and `c1bankeauction: true` in `config/scrapers.yaml`                                                                          |


**How BAANKNET is scheduled (checked in code):**

- The daemon asks the Auctra API for this source's **runtime config** (`active`, `nextRunAt`, interval), crawls when the API says it's time, then waits 5 minutes (`DAEMON_POLLING_INTERVAL_SECONDS=300`) before asking again.
- So "same schedule as BAANKNET" means the schedule is set **per source in auctra-api**, and C1 needs its source entry (C) before its daemon can run, even on staging.

---

## C. Backend registration **[Satyam, later]**

The source "C1 Bankeauction" / `C1_BANKEAUCTION`, its own scraper credential, and its schedule. Satyam will do this once the scraper is tested.

**Note:** the daemon needs the runtime config from the API to start (see B). So for daemon/worker testing we need the source registered at least in a **local or staging** auctra-api. Production can wait.

---

## D. Schedule, pacing, rollout


| #   | Item       | Decision                                                                     | Effect                                                                                                                                                                                                                                                                                      |
| --- | ---------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Schedule   | **Same as BAANKNET** (set in auctra-api, see B)                              | –                                                                                                                                                                                                                                                                                           |
| D2  | Pacing     | **60 s between list pages, 10 s between detail pages** (Baliga)              | A full run takes about **10–11 hours**: ~150 list pages × 60 s ≈ 2.5 h, ~1,400 detail pages × 10 s ≈ 4 h, NIT zips ≈ up to 4 h if paced like detail pages (less, since lots share zips). Still fits in a daily cycle. **Decided (Baliga):** NIT zip downloads wait 10 s like detail pages. |
| D3  | Separation | Separate queue and credential, and a **separate source folder in `output/`** | `output/c1_bankeauction/…`, already the case for the local run                                                                                                                                                                                                                              |
| D4  | Rollout    | **No cap. Run the full crawl directly**                                      | Staging full run, then production                                                                                                                                                                                                                                                           |


Config changes from D2: `listing_request_delay_seconds` 10 → **60**, `detail_request_delay_seconds` 5 → **10** in `C1Config`.

---

## Work order

1. **Now, no blockers:**
  - **B:** daemon + worker + `scrapers.yaml`;
  - **D2:** pacing;
  - **A1:** crawl by state;
  - **A3:** title;
  - **A2:** address from the description (word for word);
  - **A8:** skip gold.
2. **A4:** area regex for the safe cases, converted to sq ft.
3. **Register C1 in local/staging auctra-api (C)**, then a full staging run that includes the one-off state check.
4. README, MR, then production registration.

## Still open


| To         | Question                                                                                                              |
| ---------- | --------------------------------------------------------------------------------------------------------------------- |
| **Baliga** | Later: AI extraction for the addresses the rules can't find (sending descriptions to an outside API needs his OK) |
| **Anusha** | B2: is any shared module BAANKNET-only? (we'll find out while building)                                               |


## Risks

- **The site changes its format.** Columns are read by name and labels by text, so a change stops the run with a clear error.
- **The site blocks us.** We pace requests and identify ourselves. A blocked run is never marked complete, so nothing is wrongly marked stale.
- **Auctions with no state** (the 20-auction gap). Covered by the one-off check and the fallback.

