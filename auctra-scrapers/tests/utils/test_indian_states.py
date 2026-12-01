from __future__ import annotations

import pytest

from utils.indian_states import INDIAN_STATE_MAP, map_indian_state


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("MH", "Maharashtra"),  # BAANKNET codes
        ("ka", "Karnataka"),
        (" Orissa ", "Odisha"),
        ("Kerela", "Kerala"),  # C1 spellings
        ("Madhaya Pradesh", "Madhya Pradesh"),
        ("Jammu & Kashmir", "Jammu and Kashmir"),
        ("Pondicherry", "Puducherry"),
        ("Andaman and Nicobar", "Andaman and Nicobar Islands"),
    ],
)
def test_every_spelling_maps_to_one_name(raw, expected):
    assert map_indian_state(raw) == expected


def test_unknown_values_are_returned_unchanged():
    assert map_indian_state("Some New Territory") == "Some New Territory"
    assert map_indian_state(None) is None


def test_names_map_to_themselves():
    for name in set(INDIAN_STATE_MAP.values()):
        assert map_indian_state(name) == name
