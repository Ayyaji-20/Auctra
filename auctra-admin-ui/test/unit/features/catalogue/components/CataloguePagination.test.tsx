import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CataloguePagination } from "@/features/catalogue/components/CataloguePagination";

describe("catalogue pagination", () => {
  it("does not invent a cursor from a count when the API returns none", () => {
    const html = renderToStaticMarkup(
      <CataloguePagination
        total={100}
        pageSize={10}
        offset={20}
        itemCount={10}
        hasPrev={true}
        prevHref="/previous"
        nextCursor={null}
        hrefFor={(cursor) => "/next?cursor=" + cursor}
      />,
    );
    expect(html).toContain("Showing 21–30 of 100");
    expect(html).not.toContain(">Next<");
  });

  it("uses only the opaque cursor returned by the API for the next link", () => {
    const html = renderToStaticMarkup(
      <CataloguePagination
        total={100}
        pageSize={10}
        itemCount={10}
        hasPrev={false}
        prevHref="/previous"
        nextCursor="opaque-cursor"
        hrefFor={(cursor) => "/next?cursor=" + cursor}
      />,
    );
    expect(html).toContain("/next?cursor=opaque-cursor");
  });
});
