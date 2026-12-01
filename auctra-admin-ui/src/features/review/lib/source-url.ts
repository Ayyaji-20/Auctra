import { createHash } from "node:crypto";

/** SHA-1 hex of `/property-detail/{id}` — BaankNet's public URL hash segment. */
export function baankNetDetailUrlHash(propertyDetailId: string) {
  const path = `/property-detail/${propertyDetailId}`;
  return createHash("sha1").update(path).digest("hex");
}

/** Builds a BaankNet listing URL with the required path hash. */
export function baankNetListingUrl(sourcePropertyId: string) {
  const id = sourcePropertyId.trim();
  if (!/^\d+$/.test(id)) {
    return null;
  }
  return `https://baanknet.com/property-detail/${id}/${baankNetDetailUrlHash(id)}`;
}

const BAANKNET_ID_ONLY = /^https:\/\/baanknet\.com\/property-detail\/(\d+)\/?$/;
const BAANKNET_WITH_HASH =
  /^https:\/\/baanknet\.com\/property-detail\/(\d+)\/[a-f0-9]{40}$/;

function upgradeIdOnlyBaankNetUrl(sourceUrl: string) {
  const match = sourceUrl.trim().match(BAANKNET_ID_ONLY);
  if (!match) {
    return sourceUrl.trim();
  }
  return baankNetListingUrl(match[1]);
}

/** Prefer stored sourceUrl; fall back to portal-specific builders. */
export function resolveListingUrl(input: {
  sourceCode?: string | null;
  sourceUrl?: string | null;
  sourcePropertyId?: string | null;
}) {
  const stored = input.sourceUrl?.trim();
  if (stored) {
    if (BAANKNET_WITH_HASH.test(stored)) {
      return stored;
    }
    return upgradeIdOnlyBaankNetUrl(stored);
  }
  const portal = input.sourceCode?.trim().toUpperCase() ?? "";
  const listingId = input.sourcePropertyId?.trim() ?? "";
  if (!listingId) {
    return null;
  }
  if (portal === "BAANKNET" || portal.startsWith("BAANK")) {
    return baankNetListingUrl(listingId);
  }
  return null;
}
