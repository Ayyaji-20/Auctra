import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ReviewQueuePagination } from "@/features/review/components/ReviewQueuePagination";
import { totalLabel } from "@/lib/ui/total-label";
import type { ReviewQueueParams } from "@/features/review/lib/queue-params";

const firstPage = { cursorTrail: [] } as unknown as ReviewQueueParams;

describe("review queue totals", () => {
  it("shows a capped search total as 10,000+", () => {
    expect(totalLabel(10000, true)).toBe("10,000+");
    expect(totalLabel(42)).toBe("42");
    const html = renderToStaticMarkup(
      <ReviewQueuePagination
        params={firstPage}
        nextCursor="opaque-cursor"
        pageSize={20}
        total={10000}
        totalCapped
      />,
    );
    expect(html).toContain("of 10,000+");
    expect(html).toContain("cursor=opaque-cursor");
  });

  it("offers Next only with a cursor from the API", () => {
    const html = renderToStaticMarkup(
      <ReviewQueuePagination
        params={firstPage}
        nextCursor={null}
        pageSize={20}
        total={45}
      />,
    );
    expect(html).not.toContain(">Next<");
  });
});
