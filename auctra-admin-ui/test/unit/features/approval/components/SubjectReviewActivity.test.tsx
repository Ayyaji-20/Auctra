import { vi } from "vitest";
import type { ReviewActivityPage } from "@/lib/api/types/activity";
import { subjectReviewActivity } from "@/features/approval/lib/subject-activity";
import { PropertyDetailTabBar } from "@/features/catalogue/components/PropertyDetailTabBar";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SubjectReviewActivity } from "@/features/approval/components/SubjectReviewActivity";
import { feedbackForSubject } from "@/features/review/lib/subject-feedback";
import { changesSinceSentBack } from "@/features/review/lib/changes";
import { approvalWorkspace } from "../../../../helpers/approval-workspace";

vi.mock("@/features/approval/activity-actions", () => ({
  loadReviewActivityAction: vi.fn(),
}));

function resubmitted() {
  const detail = approvalWorkspace();
  const makeFeedback = (
    subjectKind: "PROPERTY" | "AUCTION",
    reasonNote: string,
  ) => ({
    kind: "REQUEST_CHANGES" as const,
    subjectKind,
    cycle: 1,
    reasonNote,
    groupName: null,
    decidedAt: null,
    decidedByName: "Reviewer",
  });
  detail.workspace.cycle = 2;
  detail.approval!.cycle = 2;
  detail.approval!.resubmission = {
    cycle: 2,
    submittedAt: "2026-10-27T10:00:00Z",
    submittedByName: "Steward",
    reasonNote: null,
    previousFeedback: [
      makeFeedback("PROPERTY", "Correct owner address"),
      makeFeedback("AUCTION", "Correct reserve amount"),
    ],
  };
  detail.workspace.previousSubjects = {
    property: {
      kind: "PROPERTY",
      cycle: 1,
      status: "CHANGES_REQUESTED",
      snapshotData: {
        data: { title: "Original title" },
        documentChecksums: [],
      },
    },
    auction: {
      kind: "AUCTION",
      cycle: 1,
      status: "PENDING",
      snapshotData: {
        data: { reservePrice: { amount: "10000", currency: "INR" } },
        documentChecksums: [],
      },
    },
  };
  detail.workspace.subjects.property.snapshotData = {
    data: { title: "Corrected title" },
    documentChecksums: [],
  };
  detail.workspace.subjects.auction.snapshotData = {
    data: { reservePrice: { amount: "12000", currency: "INR" } },
    documentChecksums: [],
  };
  return detail;
}

describe("subject review activity", () => {
  it.each(["PROPERTY", "AUCTION"] as const)(
    "shows only %s before/after changes",
    (kind) => {
      const detail = resubmitted();
      const changes = changesSinceSentBack(detail, kind);
      expect(changes.map((change) => change.field)).toEqual(
        kind === "PROPERTY" ? ["title"] : ["reserveAmount"],
      );
      const html = renderToStaticMarkup(
        <SubjectReviewActivity
          detail={detail}
          workspace={detail}
          kind={kind}
        />,
      );
      expect(html).toContain("Before");
      expect(html).toContain("Now");
      expect(html).toContain(
        kind === "PROPERTY" ? "Corrected title" : "₹12,000",
      );
      expect(html).not.toContain(
        kind === "PROPERTY" ? "₹12,000" : "Corrected title",
      );
    },
  );
  it.each(["PROPERTY", "AUCTION"] as const)(
    "keeps %s messages scoped after resubmission",
    (kind) => {
      const html = renderToStaticMarkup(
        <SubjectReviewActivity
          detail={resubmitted()}
          workspace={resubmitted()}
          kind={kind}
        />,
      );
      expect(html).toContain(
        kind === "PROPERTY"
          ? "Correct owner address"
          : "Correct reserve amount",
      );
      expect(html).not.toContain(
        kind === "PROPERTY"
          ? "Correct reserve amount"
          : "Correct owner address",
      );
      expect(html).toContain("bg-error-50");
      expect(html).not.toContain("bg-warning-50");
    },
  );
  it("keeps resubmission information inside Activity rather than above Overview", () => {
    const detail = resubmitted();
    const activity = renderToStaticMarkup(
      <SubjectReviewActivity
        detail={detail}
        workspace={detail}
        kind="PROPERTY"
      />,
    );
    expect(activity).toContain("Resubmitted after changes");
    expect(activity).toContain("Correct owner address");
    expect(activity).toContain("Corrected title");
  });
  it("counts only the subject's resubmission and displayed changes", () => {
    const detail = resubmitted();
    detail.approval!.resubmission!.previousFeedback =
      detail.approval!.resubmission!.previousFeedback.slice(0, 1);
    detail.workspace.subjects.auction.snapshotData =
      detail.workspace.previousSubjects!.auction!.snapshotData;
    expect(subjectReviewActivity(detail, "PROPERTY", detail).count).toBe(2);
    expect(subjectReviewActivity(detail, "AUCTION", detail).count).toBe(0);
    const html = renderToStaticMarkup(
      <PropertyDetailTabBar
        active="overview"
        onChange={() => {}}
        counts={{ media: 0, auctions: 0 }}
        visibleTabs={["overview", "media"]}
        includeActivity
        activityCount={2}
      />,
    );
    expect(html).toContain("Activity");
    expect(html).toContain('aria-label="2 activity items"');
    expect(html).toContain("bg-ink-100");
    expect(html).not.toContain("bg-error-50");
    const empty = renderToStaticMarkup(
      <PropertyDetailTabBar
        active="overview"
        onChange={() => {}}
        counts={{ media: 0, auctions: 0 }}
        includeActivity
        activityCount={0}
      />,
    );
    expect(empty).not.toContain("activity items");
  });
  it("puts the current correction request in Activity and counts it for that subject only", () => {
    const detail = approvalWorkspace();
    detail.approval!.feedback = {
      kind: "REQUEST_CHANGES",
      cycle: detail.approval!.cycle,
      subjectKind: "PROPERTY",
      reasonNote: "Correct the PIN code",
      decidedByName: "Reviewer",
      decidedAt: null,
      groupName: null,
    };
    const html = renderToStaticMarkup(
      <SubjectReviewActivity
        detail={detail}
        workspace={detail}
        kind="PROPERTY"
      />,
    );
    expect(html).toContain("Correct the PIN code");
    expect(html).not.toContain("No field changes recorded");
    expect(subjectReviewActivity(detail, "PROPERTY", detail).count).toBe(1);
    expect(subjectReviewActivity(detail, "AUCTION", detail).count).toBe(0);
    expect(
      renderToStaticMarkup(
        <SubjectReviewActivity
          detail={detail}
          workspace={detail}
          kind="AUCTION"
        />,
      ),
    ).not.toContain("Correct the PIN code");
  });
  it("does not relabel property feedback as auction feedback", () => {
    expect(
      feedbackForSubject(
        resubmitted().approval!.resubmission!.previousFeedback.slice(0, 1),
        "AUCTION",
      ),
    ).toEqual([]);
  });
  it("reports missing evidence rather than claiming nothing changed", () => {
    const detail = resubmitted();
    delete detail.workspace.previousSubjects;
    expect(
      renderToStaticMarkup(
        <SubjectReviewActivity
          detail={detail}
          workspace={detail}
          kind="PROPERTY"
        />,
      ),
    ).toContain("earlier version is unavailable");
  });
});

describe("recorded activity history", () => {
  it("shows earlier requests, corrections and rounds with a backend total", () => {
    const detail = approvalWorkspace();
    const page: ReviewActivityPage = {
      total: 35,
      nextCursor: "older-events",
      items: [
        {
          id: "latest",
          action: "REVIEW_CASE_SUBJECT_CHANGES_REQUESTED",
          scope: "PROPERTY",
          cycle: 2,
          createdAt: "2026-10-27T12:00:00Z",
          actorName: "Reviewer",
          groupName: null,
          reasonNote: "Change pincode",
          changes: [],
          documents: null,
        },
        {
          id: "corrected",
          action: "REVIEW_CASE_DRAFT_UPDATED",
          scope: "PROPERTY",
          cycle: 1,
          createdAt: "2026-10-26T12:00:00Z",
          actorName: "Steward",
          groupName: null,
          reasonNote: null,
          changes: [
            {
              path: "property.address.line1",
              before: "Old address",
              after: "New address",
            },
          ],
          documents: null,
        },
        {
          id: "earlier",
          action: "REVIEW_CASE_SUBJECT_CHANGES_REQUESTED",
          scope: "PROPERTY",
          cycle: 1,
          createdAt: "2026-10-25T12:00:00Z",
          actorName: "Reviewer",
          groupName: null,
          reasonNote: "Correct address",
          changes: [],
          documents: null,
        },
      ],
    };
    detail.approval!.activity = {
      property: page,
      auction: { items: [], total: 0, nextCursor: null },
    };
    const html = renderToStaticMarkup(
      <SubjectReviewActivity detail={detail} kind="PROPERTY" />,
    );
    expect(html).toContain("Change pincode");
    expect(html).toContain("Correct address");
    expect(html.indexOf("Change pincode")).toBeLessThan(
      html.indexOf("Correct address"),
    );
    expect(html).toContain("Old address");
    expect(html).toContain("New address");
    expect(html).not.toContain("Recorded changes");
    expect(html).toContain("Review cycle 1");
    expect(html).toContain("Review cycle 2");
    expect(html).toContain("Load older activity");
    expect(subjectReviewActivity(detail, "PROPERTY").count).toBe(35);
    const auction = renderToStaticMarkup(
      <SubjectReviewActivity detail={detail} kind="AUCTION" />,
    );
    expect(auction).not.toContain("Change pincode");
    expect(auction).not.toContain("Correct address");
    expect(auction).toContain("No steps taken yet.");
  });
});
