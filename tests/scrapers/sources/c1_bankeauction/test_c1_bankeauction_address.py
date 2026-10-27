from __future__ import annotations

import pytest

from scrapers.sources.c1_bankeauction.address import AddressParts, find_address
from tests.scrapers.sources.c1_bankeauction.test_c1_bankeauction_area import GUJARAT


def test_the_postal_address_after_known_as_and_situated_at_wins():
    text = (
        GUJARAT
        + ". The Said Property Is Known As And Situated At Plot No. 5, Swaminarayan Krupa, Yogi Park, "
        "Near Axis Bank, Dhrol, District Jamnagar, Gujarat, Together With All Buildings."
    )
    assert find_address(text) == AddressParts(
        line1="Plot No. 5, Swaminarayan Krupa, Yogi Park, Near Axis Bank, Dhrol, District Jamnagar, Gujarat",
        district="Jamnagar",
    )


@pytest.mark.parametrize(
    ("text", "line1"),
    [
        # cut at the measurement, boundaries or legal wording that follows
        (
            "ALL THAT PART AND PARCEL OF PRIVATE PLOT NO. 1, ADMEASURING AREA 1476 SQ FT, SITUATED AT NEAR "
            "MOHALLA SATTI, PARGANA & TEHSIL ROORKEE, DISTRICT- HARIDWAR, UTTARAKHAND-247667 East : road",
            "NEAR MOHALLA SATTI, PARGANA & TEHSIL ROORKEE, DISTRICT- HARIDWAR, UTTARAKHAND-247667",
        ),
        # "situated at:" followed by the legal opening again
        (
            "ALL THAT PIECE AND PARCEL OF PROPERTY SITUATED AT: ALL THAT PIECE AND PARCEL OF COMMERCIAL SHOP "
            "NO 203, PANMAN HOUSE, BHAVNAGAR, GUJARAT 364005 NORTH SHOP NO 202",
            "COMMERCIAL SHOP NO 203, PANMAN HOUSE, BHAVNAGAR, GUJARAT 364005",
        ),
        # no "situated at": the property's own number starts the address
        (
            "KRISHNA DISTRICT, GUDIVADA MUNICIPALITY, DOOR NO. 19/618-2, BETHAVOLU VILLAGE, AN EXTENT OF 144 SQ YDS",
            "DOOR NO. 19/618-2, BETHAVOLU VILLAGE",
        ),
        # no legal opening: the description is the address
        (
            "Wing C 2nd Floor, 11, Gladiola Paradise, Kondhwa, Pune, Maharashtra- 411048, (1100 Built Up)",
            "Wing C 2nd Floor, 11, Gladiola Paradise, Kondhwa, Pune, Maharashtra- 411048",
        ),
        ("situated at Salt Lake, Kolkata, West Bengal - 700091", "Salt Lake, Kolkata, West Bengal - 700091"),
        # trailing filler words are dropped
        ("situated at Garadadinni Village, Bagalkot District - 587116 and bounded", "Garadadinni Village, Bagalkot District - 587116"),
    ],
)
def test_line1_is_copied_word_for_word(text, line1):
    assert find_address(text).line1 == line1


@pytest.mark.parametrize(
    "text",
    [
        None,
        "All that part and parcel of the property consisting of 9 Cents standing in the name of A B",
        # "property bearing" followed by deed wording is not an address
        "property bearing Registered Sale Deed Doc. No: 3225/2020 bounded by",
    ],
)
def test_no_clean_address_leaves_line1_empty(text):
    assert find_address(text).line1 is None


@pytest.mark.parametrize(
    ("text", "district"),
    [
        ("Tehsil & District Ludhiana, Punjab", "Ludhiana"),
        ("Chengalpattu Taluk, Kancheepuram District", "Kancheepuram"),
        ("P.S. Danapur, Dist. Patna", "Patna"),
        # a sub-district or registration district is not the district
        ("Chittoor Dist, Sri Balaji Regd Dist., Puttur Sub District", "Chittoor"),
        ("tehsil and district Ludhiana property", "Ludhiana"),
    ],
)
def test_district(text, district):
    assert find_address(text).district == district


@pytest.mark.parametrize(
    ("text", "pin"),
    [
        ("Haridwar, Uttarakhand-247667", "247667"),
        ("Agra Uttar Pradesh 283203 | East", "283203"),
        ("PIN: 560 034", "560 034"),
        ("Deed No 227345 dated", None),  # a deed number, not a PIN
        ("Survey No. 118/3", None),
    ],
)
def test_postal_code(text, pin):
    assert find_address(text).postal_code == pin


@pytest.mark.parametrize(
    ("text", "district"),
    [
        # "<tehsil> and District X": the name comes after "District", not before "and"
        ("Village Besa, Tahsil and District: Nagpur along with construction", "Nagpur"),
        ("Gram Panchayat Tq Yadrami and dist Kalaburagi, (North by)", "Kalaburagi"),
        ("Bhagwanpura Mohala Teh And Distt Ab Hor, Punjab - 152116", "Ab Hor"),
        # the state written after the district is not part of it
        ("Pargana Jwalapur, Tehsil & District Haridwar Uttarakhand-249408", "Haridwar"),
    ],
)
def test_district_found_in_real_failures(text, district):
    assert find_address(text).district == district


@pytest.mark.parametrize(
    ("text", "line1"),
    [
        (
            "situated within the revenue estate of Vill. Rair Kalan, Sub Tehsil Madlauda, Distt. Panipat, vide Jamabandi",
            "Vill. Rair Kalan, Sub Tehsil Madlauda, Distt. Panipat",
        ),
        ("the land bearing Plot No. 2, Total admeasuring 2234.43 square meter", "Plot No. 2"),
        (
            "situated at Plot No. 2531/4059, Khata No. 852/259, Holding No. 75, Area: 0.094 Acre",
            "Plot No. 2531/4059, Khata No. 852/259, Holding No. 75",
        ),
    ],
)
def test_line1_edges_in_real_failures(text, line1):
    assert find_address(text).line1 == line1


def test_district_written_before_and_dist_with_nothing_after():
    assert find_address("Hagaribommanahalli Taluk Bellary and Dist. (North by)- Road").district == "Bellary"


def test_a_trailing_bracketed_label_is_trimmed():
    text = "situated at Khet No. 423 Min, Village Bara (Property Area 127.18 Sq. Mtrs.), Tehsil Kichha"
    assert find_address(text).line1 == "Khet No. 423 Min, Village Bara"


@pytest.mark.parametrize(
    ("text", "district"),
    [
        ("Property bearing Thanjavur Dist Pattukottai Registration Dist Madukkur Sub Registry", "Thanjavur"),
        ("Vi. Tarol Ta. Nasvadi Dist.Chhotaudepur Gujarat 391150 Boundaries: East", "Chhotaudepur"),
        ("Village Bhilvan, Ta. Saraswati Dist. Patan Boundaries: East: House", "Patan"),
        ("Vijayawada District-Registrar, Krishna District, Andhra Pradesh - 520015", "Krishna"),
    ],
)
def test_district_found_in_fresh_failures(text, district):
    assert find_address(text).district == district


@pytest.mark.parametrize(
    ("text", "district"),
    [
        ("Sendurai Taluk, Ariyalur District bounded on the (North by)- Vandi Path", "Ariyalur"),
        ("Singanamala Sub Division, Ananthapuramu District With In The Limits Of Sro", "Ananthapuramu"),
        ("Mangalaigiri Sub Registry, Guntur District being bounded by: East by", "Guntur"),
        ("Kundara Sub District, Kollam District belonging to the 1st certificate debtor", "Kollam"),
    ],
)
def test_legal_words_after_district_are_not_a_name(text, district):
    assert find_address(text).district == district
