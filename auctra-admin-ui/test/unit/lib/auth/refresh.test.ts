import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/resources/auth", () => ({ refreshHuman: vi.fn() }));

import { refreshHuman } from "@/lib/api/resources/auth";
import { clientIpFrom, refreshTokensOnce } from "@/lib/auth/refresh";

const tokens = (n: number) => ({
  accessToken: `at_new_${n}`,
  refreshToken: `rt_new_${n}`,
});

beforeEach(() => {
  vi.mocked(refreshHuman).mockReset();
});

describe("refreshTokensOnce", () => {
  it("rotates once for parallel requests and hands the same pair to later ones", async () => {
    vi.mocked(refreshHuman).mockResolvedValue(tokens(1) as never);
    const results = await Promise.all([
      refreshTokensOnce("rt_parallel"),
      refreshTokensOnce("rt_parallel"),
      refreshTokensOnce("rt_parallel"),
    ]);
    const late = await refreshTokensOnce("rt_parallel");

    expect(refreshHuman).toHaveBeenCalledTimes(1);
    expect(new Set([...results, late])).toEqual(new Set([tokens(1)]));
  });

  it("returns null on failure and does not remember it", async () => {
    vi.mocked(refreshHuman).mockRejectedValueOnce(new Error("replay"));
    expect(await refreshTokensOnce("rt_failing")).toBeNull();

    vi.mocked(refreshHuman).mockResolvedValueOnce(tokens(2) as never);
    expect(await refreshTokensOnce("rt_failing")).toEqual(tokens(2));
    expect(refreshHuman).toHaveBeenCalledTimes(2);
  });

  it("rejects a response without both tokens", async () => {
    vi.mocked(refreshHuman).mockResolvedValueOnce({
      accessToken: "bad",
      refreshToken: "rt_x",
    } as never);
    expect(await refreshTokensOnce("rt_malformed")).toBeNull();
  });
});

describe("clientIpFrom", () => {
  it("prefers X-Real-IP, then the last X-Forwarded-For entry", () => {
    expect(clientIpFrom(new Headers({ "x-real-ip": "10.0.0.5" }))).toBe(
      "10.0.0.5",
    );
    expect(
      clientIpFrom(
        new Headers({ "x-forwarded-for": "1.2.3.4, 203.0.113.9" }),
      ),
    ).toBe("203.0.113.9");
    expect(clientIpFrom(new Headers())).toBeNull();
  });
});
