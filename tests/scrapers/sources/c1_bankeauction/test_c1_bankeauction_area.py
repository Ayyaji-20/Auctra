from __future__ import annotations

import pytest

from scrapers.sources.c1_bankeauction.area import Area, Areas, find_area, find_areas

GUJARAT = (
    "All That Piece And Parcel Of Commercial Property Comprising A Commercial Building Together With "
    "The Land Admeasuring 190.66 Sq. Mtrs. (equivalent To 2052.00 Sq. Ft.), Being Plot No. 5 Carved Out "
    "Of Revenue Survey No. 118/3 (part), Situated Within The Revenue Limits Of Village Ghol, Taluka Dhrol, "
    "District Jamnagar, State Of Gujarat. The Original Agricultural Land Admeasuring Acre 2 Guntha 11 Has "
    "Been Converted Into Non-agricultural Land. Bounded As Under: South : 7.50 Mtrs. Wide Road"
)


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("Admeasuring Area 1000 sq.ft. Pali", Area(1000, "SQFT")),
        ("TOTAL AREA 277.77 SQ.YDS SITUATED", Area(277.77, "SQYARD")),
        ("Property Area 188.19 sq meters", Area(188.19, "SQM")),
        ("total admeasuring area Of 0.26 Hectare, situated", Area(0.26, "HECTARE")),
        ("area 1,350 Sq Ft and again 1,350 sq.ft.", Area(1350, "SQFT")),
        ("land admeasuring more or less 1.36 decimals situated at Mauza", Area(1.36, "DECIMAL")),
        ("Survey No. 12, 20 Guntas, village", Area(20, "GUNTHA")),
        ("Agricultural land measuring 39 Kanal situated", Area(39, "KANAL")),
        # the same area again in another unit keeps the first, as written
        ("83.61 Sq. Mtrs. (900 Sq. Ft.)", Area(83.61, "SQM")),
        ("measuring area 103.33 Sq. Yds., i.e. 86.39 Sq. Mtrs., situated", Area(103.33, "SQYARD")),
        ("total area as per plan 176.00 Sq. Yards147.15 SQ.Mtrs, Thunga", Area(176, "SQYARD")),
        # the original land the plot was carved out of is not the property's area
        (GUJARAT, Area(190.66, "SQM")),
    ],
)
def test_the_property_area_is_kept_exactly_as_written(text, expected):
    assert find_area(text) == expected


def test_built_up_and_carpet_areas_go_to_their_own_fields():
    assert find_areas("Admeasuring 138 Sq.Yards with plinth area of 1049.4 Sq.Ft in Sy.No.83") == Areas(
        area=Area(138, "SQYARD"), built_up=Area(1049.4, "SQFT")
    )
    assert find_areas("Flat with carpet area 650 sq.ft. and super built up area 900 sq.ft.") == Areas(
        built_up=Area(900, "SQFT"), carpet=Area(650, "SQFT")
    )


def test_a_flat_with_an_undivided_share_keeps_only_its_built_up_area():
    text = (
        "consisting of 500 sq.ft. undivided share of land out of 4980 sq.ft. of land together with "
        "Flat No.S1, having a plinth area of 925 sq.ft., in Plot Nos. 72-A measuring 2823 sq.ft."
    )
    assert find_areas(text) == Areas(built_up=Area(925, "SQFT"))


@pytest.mark.parametrize(
    ("text", "why"),
    [
        (None, "no description"),
        ("Flat No. 302, Second Floor, Sector 18", "no area"),
        ("Plot Adm. 94.94 Sq.Mt., Of Plot No.11 Adm.189.88 Sq.Mt.", "two different areas"),
        ("672 sq.ft. undivided share of land", "an undivided share, not the property"),
        ("UDS: 198.00 Sq. ft.", "UDS = undivided share"),
        ("Land measuring 39Kanal-01 Marla", "one area in two units can't be stored as one value"),
        ("admeasuring 1 Bigha 03 Kattha 17 ½ Dhur", "units the contract doesn't have"),
        ("5.50 satak together with building", "unit the contract doesn't have"),
        ("Ac.1.38 cents site", "number glued to 'Ac.'"),
        ("measuring 2157 1⁄2 sq.ft., Periyar Nagar", "a fraction"),
        ("374.3/4 Sq-yards", "a fraction"),
        ("admeasuring 45,40 sq. mtrs", "a comma typo"),
        ("consisting of 0.0162 Hectare", "more than 2 decimals would be rounded"),
    ],
)
def test_unclear_area_stays_empty(text, why):
    assert find_area(text) is None, why


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("Gf House No. 336, Property No. 321 Adm.195-17 Sq.Mtrs, Khambhi Dhar", Area(195.17, "SQM")),
        ("Flat No 9, Adm. 35-46 Sq. Mtrs, Secon D Floor", Area(35.46, "SQM")),
        ("Sub Plot No 64/P, Land Adm. 54-00 Sq.Mtrs, Shreenath Nagar", Area(54, "SQM")),
    ],
)
def test_gujarat_dash_decimals(text, expected):
    assert find_area(text) == expected


def test_a_dash_between_survey_numbers_is_not_a_decimal():
    assert find_area("Killa No. 6/1(7-0), 6/2(0-8) 7(8-0)") is None


def test_a_scanning_error_in_the_number_is_not_read():
    assert find_area("Rural, Nagaur, Rajasthan MEASUREMENT OF PROPERTY- I22 Sq.Yd.Bounded By") is None
