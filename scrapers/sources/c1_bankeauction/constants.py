from __future__ import annotations

SOURCE_NAME = "c1_bankeauction"
SITE_ORIGIN = "https://www.bankeauctions.com"
LISTING_PATH = "/home/liveAuctionDatatable//"
DETAIL_PATH = "/property/detail/{product_id}"

PAGE_SIZE = 10
# Offsets above this silently return page 1 again.
MAX_OFFSET = 1000
MAX_LEAF_COUNT = 1000

ALL_BANKS = "Organisation/Bank Name"

# The site's state filter: (id, name exactly as the site writes it), from the home page
# dropdown, checked 21 Oct 2026. utils.indian_states maps these to Auctra's names
# ("Kerela" -> "Kerala", "Orissa" -> "Odisha").
STATES: tuple[tuple[str, str], ...] = (
    ("36", "Andaman and Nicobar"),
    ("1", "Andhra Pradesh"),
    ("2", "Arunachal Pradesh"),
    ("3", "Assam"),
    ("4", "Bihar"),
    ("31", "Chandigarh"),
    ("5", "Chhattisgarh"),
    ("37", "Dadra and Nagar Haveli and Daman and Diu"),
    ("29", "Delhi"),
    ("6", "Goa"),
    ("7", "Gujarat"),
    ("8", "Haryana"),
    ("9", "Himachal Pradesh"),
    ("10", "Jammu & Kashmir"),
    ("11", "Jharkhand"),
    ("12", "Karnataka"),
    ("13", "Kerela"),
    ("38", "Ladakh"),
    ("39", "Lakshadweep"),
    ("14", "Madhaya Pradesh"),
    ("15", "Maharashtra"),
    ("16", "Manipur"),
    ("17", "Meghalaya"),
    ("18", "Mizoram"),
    ("19", "Nagaland"),
    ("20", "Orissa"),
    ("35", "Pondicherry"),
    ("21", "Punjab"),
    ("22", "Rajasthan"),
    ("23", "Sikkim"),
    ("24", "Tamil Nadu"),
    ("30", "Telangana"),
    ("25", "Tripura"),
    ("26", "Uttar Pradesh"),
    ("27", "Uttarakhand"),
    ("28", "West Bengal"),
)
