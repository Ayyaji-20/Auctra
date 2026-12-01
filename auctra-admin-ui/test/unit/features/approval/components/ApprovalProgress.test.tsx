import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ApprovalProgress,
  type ApprovalDot,
} from "@/features/approval/components/ApprovalProgress";

function dots(steps: ApprovalDot[]) {
  const html = renderToStaticMarkup(
    <ApprovalProgress
      progress={{
        completed: steps.filter((step) => step === "APPROVED").length,
        total: steps.length,
      }}
      steps={steps}
    />,
  );
  return {
    html,
    green: html.match(/bg-success-500/g)?.length ?? 0,
    red: html.match(/bg-error-500/g)?.length ?? 0,
    gray: html.match(/bg-ink-300/g)?.length ?? 0,
  };
}

describe("approval dots", () => {
  it.each([
    [["PENDING", "PENDING", "PENDING"], 0, 0, 3],
    [["APPROVED", "PENDING", "PENDING"], 1, 0, 2],
    [["APPROVED", "APPROVED", "PENDING"], 2, 0, 1],
    [["APPROVED", "APPROVED", "APPROVED"], 3, 0, 0],
    [["REJECTED", "PENDING", "PENDING"], 0, 1, 2],
    [["APPROVED", "REJECTED", "PENDING"], 1, 1, 1],
    [["APPROVED", "APPROVED", "REJECTED"], 2, 1, 0],
  ] as Array<[ApprovalDot[], number, number, number]>)(
    "%j shows %i green, %i red, %i gray",
    (steps, green, red, gray) => {
      expect(dots(steps)).toMatchObject({ green, red, gray });
    },
  );

  it("describes a rejection to assistive technology", () => {
    expect(dots(["APPROVED", "REJECTED", "PENDING"]).html).toContain(
      'aria-label="Rejected, 1 of 3 approvals"',
    );
  });

  it("falls back to completed and total without step statuses", () => {
    const html = renderToStaticMarkup(
      <ApprovalProgress progress={{ completed: 1, total: 3 }} />,
    );
    expect(html.match(/bg-success-500/g)).toHaveLength(1);
    expect(html.match(/bg-ink-300/g)).toHaveLength(2);
  });
});
