/** Adds a same-app return URL to a detail-page link. */
export function withReturnTo(href: string, returnTo: string) {
  const hashIndex = href.indexOf("#");
  const hash = hashIndex < 0 ? "" : href.slice(hashIndex);
  const withoutHash = hashIndex < 0 ? href : href.slice(0, hashIndex);
  const queryIndex = withoutHash.indexOf("?");
  const pathname =
    queryIndex < 0 ? withoutHash : withoutHash.slice(0, queryIndex);
  const searchParams = new URLSearchParams(
    queryIndex < 0 ? "" : withoutHash.slice(queryIndex + 1),
  );
  searchParams.set("returnTo", returnTo);
  return `${pathname}?${searchParams.toString()}${hash}`;
}

/** Accepts only admin-relative return URLs to prevent open redirects. */
export function resolveReturnTo(value: string | undefined, fallback: string) {
  if (
    !value?.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    return fallback;
  }

  try {
    const pathname = decodeURIComponent(value.split(/[?#]/, 1)[0] ?? "");
    const segments = pathname.split("/");
    if (
      (pathname !== "/admin" && !pathname.startsWith("/admin/")) ||
      segments.some((segment) => segment === "." || segment === "..")
    ) {
      return fallback;
    }
    return value;
  } catch {
    return fallback;
  }
}
