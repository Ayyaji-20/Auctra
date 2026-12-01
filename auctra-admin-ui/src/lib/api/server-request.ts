import { ApiError } from "@/lib/api/errors";
import { apiUrl } from "@/lib/api/config";
import type { ApiErrorBody, ApiSuccess } from "@/lib/api/types/common";

type ServerRequestOptions = {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  accessToken?: string;
  searchParams?: Record<string, string | undefined>;
  /** Operator IP, forwarded so the API rate-limits each operator separately. */
  clientIp?: string | null;
};

/** Appends defined query params onto a path. */
function withQuery(path: string, searchParams?: Record<string, string | undefined>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams ?? {})) {
    if (value) {
      params.set(key, value);
    }
  }
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

/** Server-side JSON request against the Auctra API envelope. */
export async function apiRequestServer<T>(
  path: string,
  options: ServerRequestOptions = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  if (options.accessToken) {
    headers.Authorization = `Bearer ${options.accessToken}`;
  }
  if (options.clientIp) {
    headers["X-Forwarded-For"] = options.clientIp;
  }

  const response = await fetch(apiUrl(withQuery(path, options.searchParams)), {
    method: options.method ?? "GET",
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
    cache: "no-store",
  });

  let payload: ApiSuccess<T> | ApiErrorBody;
  try {
    payload = (await response.json()) as ApiSuccess<T> | ApiErrorBody;
  } catch {
    throw new ApiError({
      message: "Something went wrong. Try again.",
      status: response.status,
      code: "INVALID_RESPONSE",
      retryable: response.status >= 500,
    });
  }

  if (!payload.success) {
    throw new ApiError({
      message: payload.error.message,
      status: response.status,
      code: payload.error.code,
      retryable: payload.error.retryable,
      requestId: payload.meta.requestId,
    });
  }

  if (
    payload.data &&
    typeof payload.data === "object" &&
    "items" in payload.data
  ) {
    return {
      ...(payload.data as object),
      nextCursor: payload.meta.nextCursor ?? null,
      limit: payload.meta.limit ?? undefined,
    } as T;
  }

  return payload.data;
}
