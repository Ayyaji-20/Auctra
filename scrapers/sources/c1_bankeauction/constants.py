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
