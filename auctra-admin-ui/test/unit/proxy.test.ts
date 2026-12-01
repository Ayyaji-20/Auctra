import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth/refresh", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/refresh")>()),
  refreshTokensOnce: vi.fn(),
}));

import { proxy } from "@/proxy";
import { refreshTokensOnce } from "@/lib/auth/refresh";
import {
  ACCESS_TOKEN_COOKIE_NAME,
  REFRESH_TOKEN_COOKIE_NAME,
  REQUEST_PATH_HEADER,
  SESSION_RETRY_COOKIE_NAME,
} from "@/lib/auth/session";

const renewed = { accessToken: "at_renewed", refreshToken: "rt_renewed" };

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_API_URL", "http://api.test");
  vi.mocked(refreshTokensOnce).mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe("proxy middleware", () => {
  it("redirects unauthenticated visitors from /admin to /login with return target", async () => {
    const request = new NextRequest("http://localhost/admin/properties");
    const response = await proxy(request);

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "http://localhost/login?from=%2Fadmin%2Fproperties",
    );
  });

  it("redirects authenticated visitors from /login to /admin by default", async () => {
    const request = new NextRequest("http://localhost/login", {
      headers: {
        cookie: `${ACCESS_TOKEN_COOKIE_NAME}=at_active_token_123`,
      },
    });
    const response = await proxy(request);

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost/admin");
  });

  it("allows visiting /login with ?reset=1 and clears retained session cookies", async () => {
    const request = new NextRequest("http://localhost/login?reset=1", {
      headers: {
        cookie: `${ACCESS_TOKEN_COOKIE_NAME}=at_retained_token; ${REFRESH_TOKEN_COOKIE_NAME}=rt_retained_token`,
      },
    });
    const response = await proxy(request);

    // Should NOT redirect back to /admin
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();

    // Verifies that session cookies are explicitly deleted
    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${ACCESS_TOKEN_COOKIE_NAME}=;`);
    expect(setCookie).toContain(`${REFRESH_TOKEN_COOKIE_NAME}=;`);
  });

  it("allows visiting /login with ?force=1 and clears retained session cookies", async () => {
    const request = new NextRequest("http://localhost/login?force=1", {
      headers: {
        cookie: `${ACCESS_TOKEN_COOKIE_NAME}=at_retained_token`,
      },
    });
    const response = await proxy(request);

    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();

    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${ACCESS_TOKEN_COOKIE_NAME}=;`);
  });

  it("refreshes an expired session and returns to the requested page", async () => {
    vi.mocked(refreshTokensOnce).mockResolvedValue(renewed as never);
    const response = await proxy(
      new NextRequest(
        "http://localhost/login?expired=1&from=%2Fadmin%2Freview%2Fabc",
        {
          headers: {
            cookie: `${ACCESS_TOKEN_COOKIE_NAME}=at_rejected; ${REFRESH_TOKEN_COOKIE_NAME}=rt_valid`,
          },
        },
      ),
    );

    expect(response.headers.get("location")).toBe(
      "http://localhost/admin/review/abc",
    );
    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${ACCESS_TOKEN_COOKIE_NAME}=at_renewed`);
    expect(setCookie).toContain(`${REFRESH_TOKEN_COOKIE_NAME}=rt_renewed`);
    expect(setCookie).toContain(`${SESSION_RETRY_COOKIE_NAME}=1`);
  });

  it("asks for sign-in, keeping the page, when the expired session cannot be refreshed", async () => {
    vi.mocked(refreshTokensOnce).mockResolvedValue(null);
    const response = await proxy(
      new NextRequest(
        "http://localhost/login?expired=1&from=%2Fadmin%2Freview%2Fabc",
        {
          headers: {
            cookie: `${ACCESS_TOKEN_COOKIE_NAME}=at_rejected; ${REFRESH_TOKEN_COOKIE_NAME}=rt_revoked`,
          },
        },
      ),
    );

    expect(response.headers.get("location")).toBe(
      "http://localhost/login?from=%2Fadmin%2Freview%2Fabc",
    );
    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${ACCESS_TOKEN_COOKIE_NAME}=;`);
    expect(setCookie).toContain(`${REFRESH_TOKEN_COOKIE_NAME}=;`);
  });

  it("does not refresh twice in a row for the same expired session", async () => {
    const response = await proxy(
      new NextRequest("http://localhost/login?expired=1&from=%2Fadmin", {
        headers: {
          cookie: `${ACCESS_TOKEN_COOKIE_NAME}=at_rejected; ${REFRESH_TOKEN_COOKIE_NAME}=rt_valid; ${SESSION_RETRY_COOKIE_NAME}=1`,
        },
      }),
    );

    expect(refreshTokensOnce).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toBe(
      "http://localhost/login?from=%2Fadmin",
    );
  });

  it("sends a signed-in visitor on /login to the safe return target only", async () => {
    const signedIn = {
      headers: { cookie: `${ACCESS_TOKEN_COOKIE_NAME}=at_active` },
    };
    const back = await proxy(
      new NextRequest("http://localhost/login?from=%2Fadmin%2Fauctions", signedIn),
    );
    expect(back.headers.get("location")).toBe("http://localhost/admin/auctions");

    const offsite = await proxy(
      new NextRequest("http://localhost/login?from=%2F%2Fevil.example", signedIn),
    );
    expect(offsite.headers.get("location")).toBe("http://localhost/admin");
  });

  it("refreshes a missing access token once and forwards the page path", async () => {
    vi.mocked(refreshTokensOnce).mockResolvedValue(renewed as never);
    const response = await proxy(
      new NextRequest("http://localhost/admin/properties?tab=ready", {
        headers: {
          cookie: `${REFRESH_TOKEN_COOKIE_NAME}=rt_valid`,
          "x-forwarded-for": "198.51.100.7",
        },
      }),
    );

    expect(refreshTokensOnce).toHaveBeenCalledWith("rt_valid", "198.51.100.7");
    expect(response.headers.get("x-middleware-request-" + REQUEST_PATH_HEADER)).toBe(
      "/admin/properties?tab=ready",
    );
    expect(response.headers.get("set-cookie") ?? "").toContain(
      `${ACCESS_TOKEN_COOKIE_NAME}=at_renewed`,
    );
  });
});
