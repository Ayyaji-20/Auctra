# Auctra Scrapers

Collection of scrapers for extracting auction data, pre-processing, and dispatching to the API.

## Getting Started

Follow these steps to set up the project locally.

### Prerequisites

- Python 3.9+ 
- git

### Installation

1. **Clone the repository:**
   ```bash
   git clone https://gitlab.com/auctra/auctra-scrapers.git
   cd auctra-scrapers
   ```

2. **Set up a virtual environment:**
   ```bash
   python -m venv .venv
   ```
   Activate the virtual environment:
   - On Windows (PowerShell): `.\\.venv\\Scripts\\Activate.ps1`
   - On Mac/Linux: `source .venv/bin/activate`

3. **Install dependencies:**
   ```bash
   pip install -r requirements.txt
   ```

4. **Environment Variables:**
   Copy the example environment file and configure it:
   ```bash
   cp .env.example .env
   ```
   Configure globals (`SCRAPER_REQUESTS_PER_SECOND`) and per-scraper secrets using
   `{SCRAPER_NAME}_API_KEY` / optional `{SCRAPER_NAME}_REQUESTS_PER_SECOND`
   (for a child with `scraper_name = "bank_a"`, use `BANK_A_API_KEY`).

### Architecture

The system uses a common `BaseScraper` class located in `scrapers/base/base_scraper.py` which provides out-of-the-box support for:
- API endpoint configuration via child `ClassVar`s
- Per-scraper API key resolution (`.env` and OS/CI env), with optional `requires_api_key`
- Default Bearer auth (`build_headers` is overridable for other schemes)
- Separate query params (`build_params`) and POST JSON body (`build_payload`)
- Politeness / rate limiting (global + optional per-scraper override)
- Error handling, logging, and `AuctionSubmission` validation
- Source scrapers in `scrapers/sources/` implement `parse_response` (and optional hooks above)
