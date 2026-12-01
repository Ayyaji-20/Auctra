import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadFile } from "@/lib/download";

describe("downloadFile", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("fetches the file and clicks a temporary download link", async () => {
    const blob = new Blob(["hello"], { type: "text/plain" });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        blob: async () => blob,
      }),
    );
    const objectUrl = "blob:mock";
    vi.stubGlobal("URL", {
      createObjectURL: vi.fn(() => objectUrl),
      revokeObjectURL: vi.fn(),
    });

    const click = vi.fn();
    const remove = vi.fn();
    const anchor = {
      href: "",
      download: "",
      rel: "",
      click,
      remove,
    };
    const appendChild = vi.fn((node: unknown) => node);
    vi.stubGlobal("document", {
      createElement: vi.fn(() => anchor),
      body: { appendChild },
    });

    await downloadFile("https://cdn.example/a.jpg", "a.jpg");

    expect(fetch).toHaveBeenCalledWith(
      "/api/files/download?url=https%3A%2F%2Fcdn.example%2Fa.jpg&fileName=a.jpg",
    );
    expect(anchor.download).toBe("a.jpg");
    expect(appendChild).toHaveBeenCalledWith(anchor);
    expect(click).toHaveBeenCalled();
    expect(remove).toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(objectUrl);
  });
});
