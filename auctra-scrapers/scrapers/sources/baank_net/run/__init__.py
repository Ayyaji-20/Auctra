#BaankNet run lifecycle helpers (import submodules by path to avoid cycles).

from scrapers.sources.baank_net.run import identity as identity
from scrapers.sources.baank_net.run import wiring as wiring

__all__ = ["identity", "wiring"]
