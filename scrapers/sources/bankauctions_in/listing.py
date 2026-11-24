import json
from html.parser import HTMLParser
from pathlib import Path

from scrapers.sources.bankauctions_in.constants import SOURCE_NAME
from utils.atomic_json import atomic_write_json
from utils.logger import get_logger

TABLE_CLASS = "v3_notice"
logger = get_logger(SOURCE_NAME)


def save_views(rows, fetch_page, path, done=None, on_saved=None):
    # Read each View page that is not already saved, and store the fields in one JSON file.
    pages = _load_pages(path)
    saved_ids = {_page_key(page) for page in pages}
    done = {str(listing_id) for listing_id in (done or [])}
    for row in rows:
        if not isinstance(row, dict):
            logger.warning("Skipping a listing row that is not an object")
            continue
        listing_id = row.get("listing_id")
        url = row.get("url")
        if not url:
            logger.warning("Skipping a listing with no url: %s", listing_id)
            continue
        key = str(listing_id or url)
        if key in saved_ids:
            logger.info("Detail page already saved for %s", key)
            if on_saved is not None and key not in done:
                on_saved(key)
            continue
        page = _ViewParser()
        try:
            logger.info("Fetching the detail page %s", url)
            page.feed(fetch_page(url))
        except Exception as exc:
            logger.warning("Detail page failed for %s: %s", url, exc)
            continue
        if not page.fields:
            logger.warning("Detail page has no auction table: %s", url)
            continue
        pages.append(
            {"listing_id": listing_id, "url": url, "fields": page.fields, "links": page.links}
        )
        saved_ids.add(key)
        atomic_write_json(path, pages)
        if on_saved is not None:
            on_saved(key)
        logger.info("Saved the results in %s", path)


def _load_pages(path):
    # Keep details already written so a resumed run does not wipe the file.
    file_path = Path(path)
    if not file_path.is_file():
        return []
    try:
        data = json.loads(file_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        logger.warning("Could not read %s, starting details again: %s", path, exc)
        return []
    if not isinstance(data, list):
        logger.warning("Details file is not a list, starting details again")
        return []
    return data


def _page_key(page):
    if not isinstance(page, dict):
        return None
    listing_id = page.get("listing_id")
    return str(listing_id or page.get("url") or "")


class _ViewParser(HTMLParser):
    # Read the auction table on a View page into fields and links.

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.fields = {}
        self.links = {}
        self._in_table = False
        self._in_cell = False
        self._cell = 0
        self._text = []
        self._hrefs = []
        self._label = None

    def handle_starttag(self, tag, attrs):
        # Enter the auction table and start a cell.
        attributes = dict(attrs)
        if tag == "table" and TABLE_CLASS in (attributes.get("class") or ""):
            self._in_table = True
        if not self._in_table:
            return
        if tag == "tr":
            self._cell = 0
            self._label = None
        if tag == "td":
            self._in_cell = True
            self._cell += 1
            self._text = []
            self._hrefs = []
        if self._in_cell and tag == "a" and attributes.get("href"):
            self._hrefs.append(attributes["href"])

    def handle_endtag(self, tag):
        # Store the label or the value when a cell ends.
        if tag == "table" and self._in_table:
            self._in_table = False
            self._in_cell = False
            return
        if tag != "td" or not self._in_cell:
            return
        text = " ".join("".join(self._text).split())
        if self._cell == 1:
            self._label = text.rstrip(":").strip()
        elif self._label:
            self.fields[self._label] = text
            if self._hrefs:
                self.links.setdefault(self._label, []).extend(self._hrefs)
        self._in_cell = False

    def handle_data(self, data):
        # Collect the text inside the current cell.
        if self._in_cell:
            self._text.append(data)
