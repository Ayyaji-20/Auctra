import { refreshHuman } from "@/lib/api/resources/auth";
import type { AuthTokens } from "@/lib/api/types/session";

/** How long the new pair is handed to late requests that still carry the old token. */
const REUSE_MS = 30_000;

const inFlight = new Map<string, Promise<AuthTokens | null>>();
const recent = new Map<string, { tokens: AuthTokens; at: number }>();

/**
 * Rotates a refresh token once. The API accepts each refresh token a single time, so
 * parallel requests (a page plus its link prefetches) and requests arriving just after
 * must share one rotation instead of racing and logging the operator out.
 */
export function refreshTokensOnce(
  refreshToken: string,
  clientIp?: string | null,
): Promise<AuthTokens | null> {
  const now = Date.now();
  for (const [token, entry] of recent) {
    if (now - entry.at > REUSE_MS) recent.delete(token);
  }
  const reused = recent.get(refreshToken);
  if (reused) return Promise.resolve(reused.tokens);
  const pending = inFlight.get(refreshToken);
  if (pending) return pending;

  const rotation = refreshHuman(refreshToken, clientIp)
    .then((tokens) => {
      if (
        !tokens?.accessToken?.startsWith("at_") ||
        !tokens.refreshToken?.startsWith("rt_")
      ) {
        return null;
      }
      recent.set(refreshToken, { tokens, at: Date.now() });
      return tokens;
    })
    .catch(() => null)
    .finally(() => inFlight.delete(refreshToken));
  inFlight.set(refreshToken, rotation);
  return rotation;
}

/**
 * The operator's address as seen by our reverse proxy: X-Real-IP, else the last
 * X-Forwarded-For entry (the one the proxy appended; earlier entries are client-supplied).
 */
export function clientIpFrom(headers: Headers): string | null {
  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const forwarded = headers
    .get("x-forwarded-for")
    ?.split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  return forwarded?.at(-1) ?? null;
}
