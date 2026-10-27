"""Address parts from the free-text description, copied word for word (never reworded).

C1 has no address fields, only the bank's legal description. These rules pick out the parts
a reviewer would type in by hand. A part that can't be found cleanly is left empty.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from utils.indian_states import INDIAN_STATE_MAP

# Where the location starts, best first. "Known as and situated at" introduces the postal
# address; "situated within the revenue limits of" only names the village.
_LOCATION_STARTS = tuple(
    re.compile(pattern, re.I)
    for pattern in (
        r"known\s+as\s+and\s+situated\s+at",
        r"(?:property\s+)?address\s*[:\-–]",
        r"situated\s+at",
        r"situate\s+at",
        r"lying\s+at",
        r"located\s+at",
        r"situated\s+in",
        r"situated\s+within\s+the\s+revenue\s+limits\s+of",
        r"situated\s+within",
    )
)
# The property's own number ("Flat No. 302", "Shop 44", "Door No. 19/618-2") starts an address.
_UNIT_START = re.compile(
    r"\b(?:flat|plot|house|shop|door|office|unit|villa|bungalow|row\s*house|h)\.?\s*"
    r"(?:no|nos|number)?\b\.?\s*[:\-]?\s*[A-Z]?[\-/]?\d",
    re.I,
)
# Legal openings; a description that doesn't start like this usually starts with the address.
_BOILERPLATE_OPENING = re.compile(
    r"^\W*(?:all\s+th(?:at|e)|schedule|description|from\s+the|the\s|property\s+bearing|lot\s+no|\d+\s*\.?\s*all)",
    re.I,
)
# Where the address ends: boundaries, measurements, ownership and other legal wording.
_STOP = re.compile(
    r"\b(?:together\s+with|bounded|boundar(?:y|ies)|bound\s+on|butted|admeasur\w*|measuring"
    r"|which\s+is|standing\s+in|owned\s+by"
    # boundaries without a colon ("North Shop No 202"), but not places like "West Bengal"
    r"|(?:east|west|north|south)\s+(?:by|shop|plot|flat|house|land|property|side|road)\b"
    r"|in\s+the\s+name\s+of|out\s+of\s+which|as\s+detailed|comprised\s+in|comprising"
    r"|having|with\s+all|along\s+with|of\s+which|and\s+bound|fitted\s+with|bearing|being"
    r"|(?:to\s+)?an\s+extent|extent\s+of|undivided|uds|built[\s\-]*up|carpet"
    r"|approved\s+by|in\s+respect\s+of|constructed|covered\s+by|vide|dated"
    r"|total\s+(?:admeasur\w*|area|land|extent|plot))\b"
    r"|\b(?:east|west|north|south)\s*(?:side)?\s*[:\-–]"
    r"|\(\s*\d[\d,.]*\s*(?:built|carpet|super|sq)"  # "(1100 Built Up)"
    # a measurement ("1000 sq ft", "2 acres") ends the address too
    r"|\d[\d,.]*\s*-?\s*(?:sq\b|sq\.|square|sft|acres?\b|hectares?|cents?\b|decimals?|gunt|kanal|marla|bigha)",
    re.I,
)
# "All that piece and parcel of (the) …" can also follow "situated at:"; it's never part of the address.
_LEGAL_OPENING = re.compile(
    r"^(?:all\s+th(?:at|e)\s+(?:piece|part|pieces|peace)s?\s+(?:and|&)\s+(?:the\s+)?parcels?\s+of\s+"
    r"(?:the\s+)?(?:immovable\s+)?(?:property\s+)?(?:being\s+|bearing\s+|consisting\s+of\s+)?)",
    re.I,
)
# "situated within the revenue estate of Vill. Rair Kalan": the place starts after "of".
_LIMITS_OPENING = re.compile(
    r"^(?:the\s+)?(?:revenue\s+)?(?:estate|limits?|jurisdiction)\s+of\s+(?:the\s+)?", re.I
)
_AREA_WORDS = re.compile(r"\b(?:sq\.?|square|sft|uds|undivided)\b", re.I)
_TRAILING_FILLER = re.compile(r"(?:[\s,.;:&\-–(]+(?:and|&|property|the|of|in|at|is|on|with|india|area))+$", re.I)
MAX_LINE = 200
_EDGE = " \t,.;:-–(\"'"

# A 6-digit PIN after "PIN", a dash, a comma or a place name, but not after "No." (survey/deed numbers).
_PIN = re.compile(
    r"(?:pin(?:\s*code)?\s*[:\-–.]?\s*|[-–]\s?|,\s*|[a-z](?<!\bno)(?<!\bnos)\s)([1-9]\d{2}\s?\d{3})(?![\d/])",
    re.I,
)
_DISTRICT_AFTER = re.compile(
    r"\bdist(?:rict|t)?\b\.?\s*[:\-–]?\s*([A-Za-z]+(?:\s+[A-Za-z]+){0,2}?)"
    r"(?=\s*(?:[,;(\-–.\d]|$|\s(?:state|taluk|taluka|tehsil|pin|and|in|property|india|u\.?p"
    r"|along|with|together|bearing|having|admeasuring|measuring|which|situated|being|bounded|boundar\w*|guj"
    r"|" + "|".join(re.escape(s) for s in sorted(INDIAN_STATE_MAP, key=len, reverse=True) if len(s) > 2)
    + r")\b))",
    re.I,
)
_DISTRICT_BEFORE = re.compile(r"\b([A-Za-z]+(?:\s+[A-Za-z]+)?)\s+(dist(?:rict|t)?)\b\.?", re.I)
# "Puttur Sub District" is not the district; "Sri Balaji Regd Dist." is only a registration area.
_SUB_DISTRICT = re.compile(r"\bsub\b", re.I)
_REGISTRATION = re.compile(r"\b(?:regd|registration|registering)\b", re.I)
# Weak last resort for line 1: "property bearing, Village Jagdalla, Ward No. 27, …"
_BEARING_START = re.compile(r"property\s+bearing\s*,?", re.I)
_DEED_WORDS = re.compile(r"^(?:registered|regd|sale\s+deed|deed|doc|document|partition|gift|title|schedule)\b", re.I)
_NOT_A_DISTRICT = {
    "registration", "sub", "revenue", "the", "said", "same", "of", "and", "in", "&",
    "tehsil", "tahsil", "tahasil", "teh", "tq", "taluk", "taluka", "taluq", "tal", "mandal", "block",
    "within", "at", "village", "bearing", "property", "proeprty", "situated", "located", "known", "as",
    "registrar", "collector", "court", "office", "bounded", "bound", "being", "belonging", "belongs", "with",
    "within", "on", "to", "for", "from", "by", "which", "that", "having", "standing", "along", "together",
}
_STATE_NAMES = sorted(INDIAN_STATE_MAP, key=len, reverse=True)


def _drop_trailing_state(name: str) -> str:
    """'Haridwar Uttarakhand' -> 'Haridwar' (the state is not part of the district)."""
    lowered = name.lower()
    for state in _STATE_NAMES:
        if len(state) > 2 and lowered.endswith(" " + state):
            return name[: -len(state)].strip()
    return name


@dataclass(frozen=True)
class AddressParts:
    line1: str | None = None
    district: str | None = None
    postal_code: str | None = None


def _window(text: str, start: int) -> str | None:
    rest = text[start:].lstrip(_EDGE)
    rest = rest[_LEGAL_OPENING.match(rest).end() :] if _LEGAL_OPENING.match(rest) else rest
    rest = rest[_LIMITS_OPENING.match(rest).end() :] if _LIMITS_OPENING.match(rest) else rest
    stop = _STOP.search(rest)
    line = rest[: stop.start()] if stop else rest
    if len(line) > MAX_LINE:
        cut = line.rfind(",", 0, MAX_LINE)
        line = line[:cut] if cut > 0 else ""
    line = line.strip(_EDGE)
    line = _TRAILING_FILLER.sub("", line).strip(_EDGE)
    if len(line) < 10 or not re.search(r"[A-Za-z]{3}", line) or _AREA_WORDS.search(line):
        return None
    return line


def find_line1(text: str) -> str | None:
    for start in _LOCATION_STARTS:
        for match in start.finditer(text):
            line = _window(text, match.end())
            if line:
                return line
    unit = _UNIT_START.search(text)
    if unit:
        line = _window(text, unit.start())
        if line:
            return line
    if not _BOILERPLATE_OPENING.search(text):
        line = _window(text, 0)
        if line:
            return line
    for match in _BEARING_START.finditer(text):
        line = _window(text, match.end())
        if line and not _DEED_WORDS.search(line):
            return line
    return None


def find_postal_code(text: str) -> str | None:
    match = _PIN.search(text)
    return match.group(1) if match else None


def find_district(text: str) -> str | None:
    """'District Jamnagar', 'Dist. Patna' or 'Kancheepuram District', in the order written.

    Sub-districts are skipped; registration districts are used only if nothing else is found.
    """
    found: list[tuple[int, str, bool]] = []
    named_after: set[int] = set()
    for match in _DISTRICT_AFTER.finditer(text):
        name = _drop_trailing_state(match.group(1).strip(_EDGE))
        before = text[max(0, match.start() - 15) : match.start()]
        if name and name.split()[0].lower() not in _NOT_A_DISTRICT and not _SUB_DISTRICT.search(before):
            found.append((match.start(), name, bool(_REGISTRATION.search(before))))
            named_after.add(match.start())
    for match in _DISTRICT_BEFORE.finditer(text):
        words = match.group(1).split()
        if any(_SUB_DISTRICT.fullmatch(w) for w in words):
            continue
        if match.start(2) in named_after:
            # "Ta. Nasvadi Dist.Chhotaudepur", "Tahsil and District: Nagpur": the name after "Dist" is
            # the district; the word before it is the taluka/tehsil.
            continue
        if re.match(r"\s*-?\s*registrar", text[match.end():], re.I):
            continue  # "Vijayawada District-Registrar" is an office, not a district
        if words[-1].lower() in ("and", "&"):
            words = words[:-1]  # "Taluk Bellary and Dist.": nothing follows, so the word before is it
        kept = [w for w in words if w.lower() not in _NOT_A_DISTRICT and not _REGISTRATION.fullmatch(w)]
        if kept:
            found.append((match.start(), " ".join(kept), any(_REGISTRATION.fullmatch(w) for w in words)))
    found.sort()
    for _, name, is_registration in found:
        if not is_registration:
            return name
    return found[0][1] if found else None


def find_address(description: str | None) -> AddressParts:
    if not description:
        return AddressParts()
    text = " ".join(description.split())
    return AddressParts(
        line1=find_line1(text),
        district=find_district(text),
        postal_code=find_postal_code(text),
    )
