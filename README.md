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
│   └── <source>/           # One folder per concrete scraper (e.g. banknet/)
├── utils/                  # HTTP client, rate limiter, logging, JSON types
├── tests/                  # pytest suite (mirrors config, scrapers, utils)
├── .env.example            # Template for environment variables
└── requirements.txt
```

| Path | Purpose |
|------|---------|
| `config/settings.py` | Loads `.env` and resolves `{SCRAPER_NAME}_API_KEY` / rate limits |
| `models/auction.py` | Normalized output every scraper must produce |
| `scrapers/base/` | Auth, HTTP, rate limiting, logging, validation — children only parse |
| `utils/http_client.py` | Retries, backoff, JSON and text/HTML responses |
| `tests/conftest.py` | Shared pytest fixtures (e.g. test `Settings`) |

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

## Architecture

The system uses a common `BaseScraper` class in `scrapers/base/base_scraper.py` which provides:

- API endpoint configuration via child `ClassVar`s (`scraper_name`, `endpoint`)
- Per-scraper API key resolution (`.env` and OS/CI env), with optional `requires_api_key`
- Default Bearer auth (`build_headers` is overridable for other schemes)
- Separate query params (`build_params`) and POST JSON body (`build_payload`)
- Politeness / rate limiting (global + optional per-scraper override)
- Error handling, logging, and `AuctionSubmission` validation
- Child scrapers implement `parse_response` (and optional hooks above)

## Known limitations (#1)

This branch is the reusable `BaseScraper` foundation only. It does **not** yet:

- Dispatch records to the Auctra backend API (no client id/secret handoff)
- Persist crawl checkpoints, batches, or run recovery state
- Map `AuctionSubmission` to the v1 `camelCase` wire contract (money/area stay internal Python types)

Those belong to later issues. `{SCRAPER_NAME}_API_KEY` is the **source** credential, not the future Auctra backend credential.

