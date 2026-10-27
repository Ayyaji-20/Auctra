"""Areas from the free-text description, kept exactly as written (no unit conversion).

Each measurement is read with the words around it:
- "190.66 Sq. Mtrs. (equivalent to 2052.00 Sq. Ft.)": the second is the same area again;
- "built up / super plinth …" goes to built-up area, "carpet …" to carpet area;
- "undivided share / UDS", "out of …", "the original land …" describe land the property is a
  share of, so they are not the property's area.
What is left fills a field only if it names one single area. Anything unclear stays empty:
several different areas in one field, more than 2 decimals (rounding would change it), a unit
word with no readable number, or a unit the contract doesn't have (satak, ground, ankanam, ares).
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from models.auction import AreaUnit

# Not "\b": "Sq. Yards147.15" and "39Kanal" have no space between number and word.
_START = r"(?<![a-z])"
_END = r"(?![a-z])"
_UNITS: tuple[tuple[AreaUnit, str], ...] = (
    ("SQFT", rf"(?:sq[\s.\-]*(?:ft|feet|fts)|square[\s\-]*(?:feet|foot|ft)|\bsft){_END}"),
    ("SQM", rf"(?:sq[\s.\-]*(?:m|mt|mts|mtr|mtrs|meters?|metres?)|square[\s\-]*(?:meters?|metres?|mtrs?)){_END}"),
    ("SQYARD", rf"(?:sq[\s.\-]*(?:yd|yds|yards?)|square[\s\-]*(?:yards?|yds)){_END}"),
    ("ACRE", rf"{_START}acres?{_END}"),
    ("HECTARE", rf"{_START}hectares?{_END}"),
    ("CENT", rf"{_START}cents?{_END}"),
    ("DECIMAL", rf"{_START}(?:decimals?|decs?){_END}"),
    ("GUNTHA", rf"{_START}(?:gunthas?|guntas?){_END}"),
    ("KANAL", rf"{_START}kanals?{_END}"),
    ("MARLA", rf"{_START}marlas?{_END}"),
    ("BIGHA", rf"{_START}bighas?{_END}"),
)
_UNIT = "|".join(f"(?:{pattern})" for _, pattern in _UNITS)
_ANY_UNIT = re.compile(_UNIT, re.I)
# A number not glued to a fraction or another number ("374.3/4" must not read as "4").
# A number touching a fraction ("2157 1⁄2", "17 ½") is never read on its own.
# "Adm.195.17" is fine; "Ac.1.38 cents" (1 acre 38 cents) is not one number.
# "I22 Sq.Yd" is a scanning error for 122: a number glued to I, l or O is not read.
_NUMBER = r"(?<![\d/,⁄½¼¾IlO])(?<!\d\.)(?<![Aa][Cc]\.)(\d+(?:,\d{2,3})*(?:\.\d+)?)(?![\d/⁄½¼¾])"
# "1000 sq ft" or, written the other way round, "Sq. feet: 1040.00" / "Acre 2".
_MEASURE = re.compile(rf"{_NUMBER}\s*-?\s*({_UNIT})|({_UNIT})\s*[:)\-–]*\s*{_NUMBER}", re.I)
# Units the contract doesn't have. Their presence makes the areas unclear, so all stay empty.
_OTHER_UNITS = re.compile(
    r"\b(?:satak|grounds?|ankanams?|biswas?|ares?|centiares?|kattha|dhurs?|chhataks?|perch(?:es)?)\b", re.I
)

# The words around a measurement say what it measures.
_SAME_AGAIN = re.compile(
    r"^[\s.,:(\[]*(?:equivalent\s+to|equal\s+to|i\.?\s*e\.?|or|=|approx\.?)?[\s.,:(\[]*$", re.I
)
_SHARE = re.compile(r"undivided|\buds\b|\bshare\b", re.I)
_PARENT = re.compile(r"\bout\s+of\b|\boriginal\b|\bof\s+which\b|\bwhole\b|\btotal\s+extent\b", re.I)
_BUILT = re.compile(r"built|plinth|super|saleable|constructed|construction", re.I)
_CARPET = re.compile(r"carpet", re.I)
_STANDARD = {"SQFT", "SQM", "SQYARD", "ACRE", "HECTARE"}
# "Acre 2 Guntha 11", "39 Kanal-01 Marla": one measurement in two units.
_COMPOUND_GAP = re.compile(r"^[\s\-–,&]*(?:and)?[\s\-–]*$", re.I)
_BEFORE = 40


@dataclass(frozen=True)
class Area:
    value: float
    unit: AreaUnit


@dataclass(frozen=True)
class Areas:
    area: Area | None = None
    built_up: Area | None = None
    carpet: Area | None = None


@dataclass(frozen=True)
class _Measure:
    start: int
    end: int
    value: float | None  # None: the number can't be used as written
    unit: AreaUnit


def _unit_of(text: str) -> AreaUnit:
    for unit, pattern in _UNITS:
        if re.fullmatch(pattern, text.strip(), re.I):
            return unit
    raise ValueError(text)


def _number(text: str) -> float | None:
    """'1,000' and '1,00,000' are fine; '45,40' (a typo for 45.40?) and '0.0162' are not."""
    if "," in text and len(text.split(".")[0].rsplit(",", 1)[1]) != 3:
        return None
    if "." in text and len(text.split(".")[1]) > 2:
        return None
    value = float(text.replace(",", ""))
    return value if value > 0 else None


# Gujarat style "Adm.195-17 Sq.Mtrs" / "54-00 Sq.Mtrs" means 195.17 / 54.00 (only right before a square unit).
_DASH_DECIMAL = re.compile(r"(?<![\d/\-])(?<!\d\.)(\d+)-(\d{2})(?=\s*(?:sq|square))", re.I)


def _dash_decimals(text: str) -> str:
    return _DASH_DECIMAL.sub(r"\1.\2", text)


def _measures(text: str) -> list[_Measure]:
    text = _dash_decimals(text)
    found = []
    for match in _MEASURE.finditer(text):
        if match.group(1):
            number, unit = match.group(1), match.group(2)
        else:
            unit, number = match.group(3), match.group(4)
        found.append(_Measure(match.start(), match.end(), _number(number), _unit_of(unit)))
    return found


def _single(measures: list[_Measure]) -> Area | None:
    values = {(m.value, m.unit) for m in measures}
    if len(values) != 1:
        return None  # none, or several areas we can't choose between
    value, unit = next(iter(values))
    return Area(value, unit) if value is not None else None


def _is_same_again(previous: _Measure | None, measure: _Measure, text: str) -> bool:
    if previous is None or measure.unit == previous.unit:
        return False
    # "Acre 2 Guntha 11" is one area in two units, not the same area twice
    if measure.unit not in _STANDARD or previous.unit not in _STANDARD:
        return False
    return bool(_SAME_AGAIN.match(text[previous.end : measure.start]))


def find_areas(description: str | None) -> Areas:
    if not description:
        return Areas()
    text = _dash_decimals(" ".join(description.split()))
    measures = _measures(text)
    if _OTHER_UNITS.search(text) or len(_ANY_UNIT.findall(text)) != len(measures):
        return Areas()  # a unit we can't hold, or a unit word with no readable number
    # A flat sold with an undivided share of land: other land figures are the building's plot.
    shared_land = bool(_SHARE.search(text))

    groups: dict[str, list[_Measure]] = {"land": [], "built": [], "carpet": [], "skip": []}
    previous: _Measure | None = None
    previous_group = "skip"
    for measure in measures:
        gap = text[previous.end : measure.start] if previous else ""
        if _is_same_again(previous, measure, text):
            group = "skip"
        elif previous is not None and _COMPOUND_GAP.match(gap):
            group = previous_group
            # one value can't be stored in two units, so that field stays empty
            groups[group].append(_Measure(measure.start, measure.end, None, measure.unit))
            previous, previous_group = measure, group
            continue
        else:
            before = text[max(0, measure.start - _BEFORE) : measure.start]
            after = text[measure.end : measure.end + 30]
            if _SHARE.search(before[-25:]) or _SHARE.search(after) or _PARENT.search(before):
                group = "skip"
            elif _CARPET.search(before):
                group = "carpet"
            elif _BUILT.search(before):
                group = "built"
            else:
                group = "skip" if shared_land else "land"
        groups[group].append(measure)
        previous, previous_group = measure, group
    return Areas(
        area=_single(groups["land"]),
        built_up=_single(groups["built"]),
        carpet=_single(groups["carpet"]),
    )


def find_area(description: str | None) -> Area | None:
    return find_areas(description).area
