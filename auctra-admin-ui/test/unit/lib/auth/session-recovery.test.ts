import { beforeEach, describe, expect, it, vi } from "vitest";

// Mock next/headers cookies
const mockCookieStore = {
  get: vi.fn(),
  set: vi.fn(),
  delete: vi.fn(),
};

vi.mock("next/headers", () => ({
  cookies: vi.fn(() => Promise.resolve(mockCookieStore)),
}));

import * as authApi from "@/lib/api/resources/auth";
import { getSessionAccess } from "@/lib/api/server-session";
import {
  ACCESS_TOKEN_COOKIE_NAME,
  REFRESH_TOKEN_COOKIE_NAME,
} from "@/lib/auth/session";

describe("failed-profile and session recovery", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockCookieStore.get.mockReset();
    mockCookieStore.set.mockReset();
    mockCookieStore.delete.mockReset();
  });

  it("returns unavailable when account profile loading fails with retained access cookie", async () => {
    mockCookieStore.get.mockImplementation((name: string) => {
      if (name === ACCESS_TOKEN_COOKIE_NAME) {
        return { value: "at_retained_valid_cookie" };
      }
      return undefined;
    });

    vi.spyOn(authApi, "getHumanProfile").mockRejectedValue(
      new Error("API network failure while loading /auth/me"),
    );

    const access = await getSessionAccess();

    expect(access.status).toBe("unavailable");
    if (access.status === "unavailable") {
      expect(access.message).toBe("Couldn't load your account. Try again.");
    }
  });

  it("attempts token refresh when profile call returns 401 and returns unavailable if refresh fails", async () => {
    mockCookieStore.get.mockImplementation((name: string) => {
      if (name === ACCESS_TOKEN_COOKIE_NAME) {
        return { value: "at_expired_cookie" };
      }
      if (name === REFRESH_TOKEN_COOKIE_NAME) {
        return { value: "rt_expired_refresh" };
      }
      return undefined;
    });

    // Profile throws 401
    const authError = Object.assign(new Error("Unauthorized"), {
      status: 401,
      code: "AUTHENTICATION_REQUIRED",
    });
    vi.spyOn(authApi, "getHumanProfile").mockRejectedValue(authError);
    // Refresh also fails
    vi.spyOn(authApi, "refreshHuman").mockRejectedValue(new Error("Invalid refresh token"));

    const access = await getSessionAccess();

    expect(access.status).toBe("unavailable");
  });
});
