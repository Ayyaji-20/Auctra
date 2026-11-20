from html.parser import HTMLParser

from utils.atomic_json import atomic_write_json


def save_views(rows, fetch_page, path):
    pages = []
    for row in rows:
        page = _ViewParser()
        page.feed(fetch_page(row["url"]))
        if not page.fields:
            continue
        pages.append(
            {"listing_id": row["listing_id"], "url": row["url"], "fields": page.fields, "links": page.links}
        )
        atomic_write_json(path, pages)


class _ViewParser(HTMLParser):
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
        attributes = dict(attrs)
        if tag == "table" and "v3_notice" in (attributes.get("class") or ""):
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
        if self._in_cell:
            self._text.append(data)
