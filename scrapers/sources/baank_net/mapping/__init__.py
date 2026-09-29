#BaankNet source to AuctionSubmission mapping helpers.

from scrapers.sources.baank_net.mapping.fields import *  # noqa: F403
from scrapers.sources.baank_net.mapping import fields as fields
from scrapers.sources.baank_net.mapping import json_guards as json_guards

__all__ = ["fields", "json_guards"]
