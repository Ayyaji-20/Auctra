from __future__ import annotations

from dataclasses import dataclass, field
from html.parser import HTMLParser

EVENT_NO = "Event No."


@dataclass
class DetailPage:
    """Every label/value pair on a detail page, plus the links inside each value."""

    fields: dict[str, str] = field(default_factory=dict)
    links: dict[str, list[str]] = field(default_factory=dict)

    @property
    def event_id(self) -> str | None:
        return self.fields.get(EVENT_NO) or None


class _DetailParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.page = DetailPage()
        self._side: str | None = None
        self._depth = 0
        self._text: list[str] = []
        self._hrefs: list[str] = []
        self._label: str | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attributes = dict(attrs)
        if self._side is not None:
            if tag == "div":
                self._depth += 1
            if tag == "a" and attributes.get("href"):
                self._hrefs.append(attributes["href"] or "")
            return
        if tag != "div":
            return
        classes = (attributes.get("class") or "").split()
        if "detl-left" in classes:
            self._start("left")
        elif "detl-right" in classes:
            self._start("right")

    def handle_endtag(self, tag: str) -> None:
        if self._side is None or tag != "div":
            return
        if self._depth:
            self._depth -= 1
            return
        self._finish()

    def handle_data(self, data: str) -> None:
        if self._side is not None:
            self._text.append(data)

    def _start(self, side: str) -> None:
        self._side = side
        self._depth = 0
        self._text = []
        self._hrefs = []

    def _finish(self) -> None:
        text = " ".join("".join(self._text).split())
        if self._side == "left":
            self._label = text.rstrip(" :").strip()
        elif self._label:
            self.page.fields[self._label] = text
            if self._hrefs:
                self.page.links[self._label] = list(self._hrefs)
            self._label = None
        self._side = None


def parse_detail_page(html: str) -> DetailPage:
    parser = _DetailParser()
    parser.feed(html)
    parser.close()
    return parser.page
