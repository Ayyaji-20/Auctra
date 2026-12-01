import { beforeEach, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({
  values: new Map<string, string>(),
  writable: true,
  get(name: string) {
    const value = this.values.get(name);
    return value === undefined ? undefined : { name, value };
  },
  set(name: string, value: string) {
    if (!this.writable)
      throw new Error(
        "Cookies can only be modified in a Server Action or Route Handler.",
      );
    this.values.set(name, value);
  },
}));

vi.mock("next/headers", () => ({
  cookies: async () => jar,
  headers: async () => new Headers(),
}));
vi.mock("@/lib/auth/refresh", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/refresh")>()),
  refreshTokensOnce: vi.fn(),
}));

import { refreshSessionTokens } from "@/lib/api/server-session";
import { refreshTokensOnce } from "@/lib/auth/refresh";
import {
  ACCESS_TOKEN_COOKIE_NAME,
  REFRESH_TOKEN_COOKIE_NAME,
} from "@/lib/auth/session";

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_API_URL", "http://api.test");
  vi.mocked(refreshTokensOnce).mockReset();
  jar.values = new Map([[REFRESH_TOKEN_COOKIE_NAME, "rt_current"]]);
});

describe("refreshSessionTokens", () => {
  it("does not rotate while a page renders, where the new token could not be saved", async () => {
    jar.writable = false;
    expect(await refreshSessionTokens()).toBeNull();
    expect(refreshTokensOnce).not.toHaveBeenCalled();
  });

  it("rotates and saves both cookies in a server action or route handler", async () => {
    jar.writable = true;
    vi.mocked(refreshTokensOnce).mockResolvedValue({
      accessToken: "at_next",
      refreshToken: "rt_next",
    } as never);

    expect(await refreshSessionTokens()).toBe("at_next");
    expect(jar.values.get(ACCESS_TOKEN_COOKIE_NAME)).toBe("at_next");
    expect(jar.values.get(REFRESH_TOKEN_COOKIE_NAME)).toBe("rt_next");
  });
});
