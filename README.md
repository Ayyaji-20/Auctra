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
   - On Windows: `.venv\Scripts\activate`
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
   *Edit `.env` to add any necessary setup variables such as individual API keys for the scrapers.*

### Architecture

The system uses a common `BaseScraper` class located in `scrapers/base/base_scraper.py` which provides out-of-the-box support for:
- API endpoint configurations
- Security API key handling configuration per child scraper
- Request politeness and rate limiting
- Detailed error handling and standardized logging
- Data parsing standardization via abstract methods
