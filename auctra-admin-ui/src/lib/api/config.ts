/** Resolves the API origin from NEXT_PUBLIC_API_URL, or same-origin when blank. */
export function getApiBaseUrl() {
  return (process.env.NEXT_PUBLIC_API_URL ?? "").replace(/\/$/, "");
}

/** True when the UI should call the external Auctra API instead of mock auth. */
export function hasApiBaseUrl() {
  return getApiBaseUrl().length > 0;
}

/** Builds a v1 operations path against the configured API origin. */
export function apiUrl(path: string) {
  const base = getApiBaseUrl();
  return `${base}${path}`;
}
