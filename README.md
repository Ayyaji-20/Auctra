# Auctra Scrapers

Collection of scrapers for extracting auction data, pre-processing, and dispatching to the API.

## Project structure

```
auctra-scrapers/
├── config/                 # App settings (.env, per-scraper keys and rate limits)
│   └── settings.py
├── models/                 # Shared data shapes returned by every scraper
│   └── auction.py          # AuctionSubmission, PropertySubmission, Address, ...
├── scrapers/
│   ├── base/               # BaseScraper framework (shared by all sources)
│   │   ├── base_scraper.py
│   │   └── exceptions.py   # ScrapeError
│   └── sources/            # Concrete scrapers (e.g. baank_net.py)
├── utils/                  # HTTP client, rate limiter, logging, JSON types
├── ingestion/v1/           # Wire serializer for API ingestion contract (#12)
├── contracts/ingestion/v1/ # Pinned manifest checksum (#12)
├── tests/                  # pytest suite (mirrors config, scrapers, utils)
│   ├── fixtures/baanknet/  # Redacted BAANKNET listing fixtures (issue #4)
│   └── ingestion/v1/       # Offline wire contract tests (#12)
├── docs/                   # Repository documentation (source contracts, runbooks)
├── .env.example            # Template for environment variables
└── requirements.txt
```

| Path | Purpose |
|------|---------|
| `config/settings.py` | Loads `.env` and resolves `{SCRAPER_NAME}_API_KEY` / rate limits |
| `models/auction.py` | Normalized output every scraper must produce |
| `scrapers/base/` | Auth, HTTP, rate limiting, logging, validation — children only parse |
| `scrapers/sources/` | Concrete source scrapers (e.g. BaankNet) |
| `utils/http_client.py` | Retries, backoff, JSON and text/HTML responses |
| `tests/conftest.py` | Shared pytest fixtures (e.g. test `Settings`) |
| `tests/fixtures/baanknet/` | Redacted BAANKNET parser fixtures; see [tests/fixtures/baanknet/README.md](tests/fixtures/baanknet/README.md) |
| `docs/` | Source + ingestion contracts (see [docs/README.md](docs/README.md)) |
| `docs/INGESTION_CONTRACT_V1.md` | Scraper↔API ingestion v1 freeze (issue #12) |
| `ingestion/v1/` | Python → camelCase wire serializer |
| `contracts/ingestion/v1/manifest.pin.json` | Pinned API manifest checksum |

## Getting started

### Prerequisites

- Python 3.9+
- git

### Installation

**1. Clone the repository**

```bash
git clone https://gitlab.com/auctra/auctra-scrapers.git
cd auctra-scrapers
```

**2. Create and activate a virtual environment**

Mac/Linux:

```bash
python -m venv .venv
source .venv/bin/activate
```

Windows (PowerShell) — use the `py` launcher if `python` is not on PATH:

```powershell
py -m venv .venv
.venv\Scripts\activate
```

**3. Install dependencies**

```bash
pip install -r requirements.txt
```

**4. Environment variables**

Mac/Linux:

```bash
cp .env.example .env
```

Windows (PowerShell):

```powershell
Copy-Item .env.example .env
```

Configure globals and per-scraper values in `.env`:

- `SCRAPER_REQUESTS_PER_SECOND` — default rate limit for all scrapers
- `{SCRAPER_NAME}_API_KEY` — optional/required per source (see `requires_api_key`)
- `{SCRAPER_NAME}_REQUESTS_PER_SECOND` — optional per-scraper rate override

Example: a child with `scraper_name = "bank_a"` uses `BANK_A_API_KEY` and optionally `BANK_A_REQUESTS_PER_SECOND`.

### Running tests

With the virtual environment activated, from the project root:

```bash
pytest
```

Or:

```bash
python -m pytest
```

Ingestion contract v1 tests (issue #12) need the API contract package on disk:

- Default: sibling checkout `../auctra-api/contracts/ingestion/v1`
- Or set `AUCTRA_API_CONTRACTS` to that folder

```bash
pytest tests/ingestion/v1 -q
```

Pinned checksum: see [`contracts/ingestion/v1/manifest.pin.json`](contracts/ingestion/v1/manifest.pin.json).  
Full contract rules: [docs/INGESTION_CONTRACT_V1.md](docs/INGESTION_CONTRACT_V1.md).

**CI note:** clone/cache `auctra-api` at the commit that matches the pin, set `AUCTRA_API_CONTRACTS`, then run `pytest`. Do not start HTTP client work until API owner review of the #12 freeze.

## BaankNet discovery (issues #2 / #8)

Scraper that walks [baanknet.com](https://baanknet.com) listing pages for the launch scope (Bengaluru + Union Bank) and writes a discovery summary JSON locally.

### Run the scraper

With the virtual environment activated, from the project root:

```bash
py main.py
```

Or:

```bash
python main.py
```

### Output

- Default output file: `baank_net_properties.json` (gitignored)
- Includes `listingRefs`, raw `_source` properties, and run metadata (`runMode`, `runState`, `isComplete`, `stopReason`, `durationSeconds`, `pagesVisited`, `duplicatesSkipped`, `visitedDiscoveryStates`, `paginationLoopDetected`)
- Same-run dedupe uses an in-memory seen set keyed `BAANKNET:{propertyDetailId}`; it resets on the next run
- Local/dev with `BAANK_NET_PAGE_LIMIT` set → `LIMITED` / `isComplete: false`
- Full crawl (page limit unset) until source termination → `COMPLETE` / `isComplete: true`
- Also returns normalized `AuctionSubmission` objects through `BaseScraper.run()` for validation

### Configuration

Launch scope and pagination are read from `Settings` (`.env` or environment):

| Variable | Default | Meaning |
|---|---|---|
| `BAANK_NET_CITY_ID` | `3974` | City filter (Bengaluru) |
| `BAANK_NET_CITY_NAME` | `Bengaluru` | Label written to raw JSON metadata |
| `BAANK_NET_BANK_ID` | `11` | Bank filter (Union Bank of India) |
| `BAANK_NET_BANK_NAME` | `Union Bank of India` | Label written to raw JSON metadata |
| `BAANK_NET_PAGE` | `1` | Start page (1-based) |
| `BAANK_NET_LIMIT` | `10` | Page size per listing API request |
| `BAANK_NET_PAGE_LIMIT` | unset | Max pages to visit; set for local (e.g. `1`), omit for full crawl |
| `BAANK_NET_FETCH_DETAIL` | `true` | On-demand detail GET when listing omits branch, bank property id, or description; set `false` to disable |
| `BAANK_NET_REQUESTS_PER_SECOND` | unset (uses global `1.0`) | BaankNet politeness; `0.5` ≈ 2s between requests |

Example: local trial of one page of 5 listings:

```bash
BAANK_NET_LIMIT=5 BAANK_NET_PAGE_LIMIT=1 py main.py
```


## Architecture

The system uses a common `BaseScraper` class in `scrapers/base/base_scraper.py` which provides:

- API endpoint configuration via child `ClassVar`s (`scraper_name`, `endpoint`)
- Per-scraper API key resolution (`.env` and OS/CI env), with optional `requires_api_key`
- Default Bearer auth (`build_headers` is overridable for other schemes)
- Separate query params (`build_params`) and POST JSON body (`build_payload`)
- Politeness / rate limiting (global + optional per-scraper override)
- Error handling, logging, and `AuctionSubmission` validation
- Source scrapers in `scrapers/sources/` implement `parse_response` (and optional hooks above)
