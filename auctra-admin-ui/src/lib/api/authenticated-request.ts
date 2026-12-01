import { ApiError, isAuthFailure } from "@/lib/api/errors";
import { apiRequestServer } from "@/lib/api/server-request";
import {
  getServerAccessToken,
  refreshSessionTokens,
} from "@/lib/api/server-session";

type AuthenticatedRequestOptions = {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  searchParams?: Record<string, string | undefined>;
};

function authenticationRequiredError() {
  return new ApiError({
    message: "Sign in to continue.",
    status: 401,
    code: "AUTHENTICATION_REQUIRED",
    retryable: false,
  });
}

/** Server-side API call that attaches the operator access token from cookies. */
export async function apiRequestAuthed<T>(
  path: string,
  options: AuthenticatedRequestOptions = {},
) {
  let accessToken = await getServerAccessToken();
  if (!accessToken) {
    accessToken = await refreshSessionTokens();
    if (!accessToken) {
      throw authenticationRequiredError();
    }
  }

  try {
    return await apiRequestServer<T>(path, { ...options, accessToken });
  } catch (error) {
    if (!isAuthFailure(error)) {
      throw error;
    }

    const refreshedAccessToken = await refreshSessionTokens();
    if (!refreshedAccessToken) {
      throw error;
    }

    return apiRequestServer<T>(path, {
      ...options,
      accessToken: refreshedAccessToken,
    });
  }
}
