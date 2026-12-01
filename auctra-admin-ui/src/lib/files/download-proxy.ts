const IS_DEV =
  process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test";

/** Hostnames allowed for same-origin download proxying (SSRF guard). */
function defaultAllowedHosts(): Set<string> {
  // Only allow localhost in development/test environments
  if (IS_DEV) {
    return new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
  }
  return new Set();
}

function configuredAllowedHosts(): Set<string> {
  const fromEnv = (process.env.FILE_PROXY_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
  return new Set([...defaultAllowedHosts(), ...fromEnv]);
}

/**
 * S3 endpoints only (`s3.amazonaws.com`, `s3.<region>…`, `<bucket>.s3.<region>…`, `s3-<region>…`):
 * not every amazonaws.com service, which would let an operator make the server call
 * API Gateway, Lambda URLs or other AWS endpoints. Other hosts: FILE_PROXY_ALLOWED_HOSTS.
 */
const S3_HOST = /^(?:[a-z0-9.-]+\.)?s3(?:[.-][a-z0-9-]+)*\.amazonaws\.com$/;

/** True when the admin BFF may fetch this URL on behalf of a signed-in operator. */
export function isAllowedFileDownloadUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  // Must have no userinfo credentials
  if (parsed.username !== "" || parsed.password !== "") {
    return false;
  }

  // Scheme must be https (or http explicitly in dev/test for LocalStack)
  if (parsed.protocol === "https:") {
    // Allowed
  } else if (parsed.protocol === "http:" && IS_DEV) {
    // Only permit http on allowed local dev hosts
  } else {
    return false;
  }

  const hostname = parsed.hostname.toLowerCase();
  if (configuredAllowedHosts().has(hostname)) {
    return true;
  }

  return S3_HOST.test(hostname);
}

/** Safe filename for Content-Disposition attachment headers. */
export function sanitizeDownloadFilename(fileName: string): string {
  const base = fileName.split(/[/\\]/).pop()?.trim() || "download";
  return base.replace(/["\r\n]/g, "_").slice(0, 200);
}
