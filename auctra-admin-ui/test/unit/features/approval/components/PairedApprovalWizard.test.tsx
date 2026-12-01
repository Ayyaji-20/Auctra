import { ApprovalFeedbackCallout } from "@/features/review/components/ReviewApprovalPanel";
import { SubjectDecisionDialog } from "@/features/approval/components/WorkspaceDecisions";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SaveOverlay } from "@/components/shared/SaveOverlay";
import { PairedApprovalWizard } from "@/features/approval/components/PairedApprovalWizard";
import { PairedApprovalStepBar } from "@/features/approval/components/PairedApprovalStepBar";
import { WorkspaceSignoffsSidebar } from "@/features/approval/components/WorkspaceSignoffsSidebar";
import { FALLBACK_OPERATIONS_REFERENCE_DATA } from "@/lib/reference-data";
import { approvalWorkspace } from "../../../../helpers/approval-workspace";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/hooks/useQueueBadges", () => ({
  useQueueBadges: () => ({ refreshBadges: vi.fn() }),
}));
vi.mock("@/features/approval/actions", () => ({
  approvePairAction: vi.fn(),
  saveApprovalSubjectAction: vi.fn(),
  decideSubjectAction: vi.fn(),
  requestLegacyResubmissionAction: vi.fn(),
}));
describe("paired review presentation", () => {
  it("shows Edit before entering edit mode and returns to the original filtered table", () => {
    const html = renderToStaticMarkup(
      <PairedApprovalWizard
        workspace={approvalWorkspace()}
        permissions={["candidate:approve"]}
        groups={[{ id: "legal-group", code: "LEGAL", name: "Legal" }]}
        referenceData={FALLBACK_OPERATIONS_REFERENCE_DATA}
        returnTo="/admin/auctions?tab=awaiting&city=Pune"
      />,
    );
    expect(html).toContain(">Edit</button>");
    expect(html).not.toContain("Legal Admin sign-off");
    expect(html.match(/>Edit<\/button>/g)).toHaveLength(1);
    expect(html.indexOf(">Edit</button>")).toBeLessThan(
      html.indexOf("Property details"),
    );
    expect(html).toContain("Step 1 of 2");
    expect(html).toContain("Continue to auction");
    expect(html).toContain("Images &amp; documents");
    expect(html).toContain("Overview");
    expect(html).toContain(">Activity</button>");
    expect(html).toContain("/admin/auctions?tab=awaiting&amp;city=Pune");
    expect(html).not.toContain("Publish property");
    expect(html).not.toContain("Actions</");
  });
  it.each(["property", "auction"] as const)(
    "locks only the returned subject when %s changes are requested",
    (kind) => {
      const workspace = approvalWorkspace();
      workspace.workspace.subjects[kind].status = "CHANGES_REQUESTED";
      workspace.approval!.approvalInProgress = false;
      workspace.approval!.feedback = {
        kind: "REQUEST_CHANGES",
        reasonNote: "Correct the owner",
        decidedByName: "Super Admin",
        groupName: null,
        decidedAt: "2026-10-27T10:00:00Z",
        cycle: workspace.workspace.cycle,
        subjectKind: kind === "property" ? "PROPERTY" : "AUCTION",
      };
      const html = renderToStaticMarkup(
        <PairedApprovalWizard
          workspace={workspace}
          permissions={["candidate:approve"]}
          groups={[]}
          referenceData={FALLBACK_OPERATIONS_REFERENCE_DATA}
          returnTo="/admin/properties?tab=awaiting"
        />,
      );
      expect(html).toContain("Step 1 of 2");
      expect(html).toContain("Continue to auction");
      expect(html).not.toContain("Correct the owner");
      // The ended round has nothing to approve, so no Approvals card.
      expect(html).not.toContain(">Approvals<");
      expect(html).not.toContain("Round ended");
      expect(html.includes(">Edit</button>")).toBe(kind !== "property");
      expect(html).not.toContain("by Super Admin");
      // Step 1 actions are disabled only when the property itself was sent back.
      const requestChanges = html.match(
        /<button[^>]*>Request changes<\/button>/,
      )?.[0];
      const rejectProperty = html.match(
        /<button[^>]*>Reject property<\/button>/,
      )?.[0];
      expect(requestChanges).toBeDefined();
      expect(rejectProperty).toBeDefined();
      const propertyReturned = kind === "property";
      expect(requestChanges!.includes('disabled=""')).toBe(propertyReturned);
      expect(rejectProperty!.includes('disabled=""')).toBe(propertyReturned);
    },
  );

  it("keeps the Approvals card while a round is in progress", () => {
    const html = renderToStaticMarkup(
      <WorkspaceSignoffsSidebar workspace={approvalWorkspace()} />,
    );
    expect(html).toContain(">Approvals<");
  });

  it("does not mistake a past cycle's feedback for a current change request", () => {
    const workspace = approvalWorkspace();
    workspace.approval!.feedback = {
      kind: "REQUEST_CHANGES",
      reasonNote: "Old correction",
      decidedByName: "Reviewer",
      groupName: "Bank",
      decidedAt: null,
      cycle: workspace.workspace.cycle - 1,
    };
    const html = renderToStaticMarkup(
      <WorkspaceSignoffsSidebar workspace={workspace} />,
    );
    expect(html).not.toContain("Old correction");
  });

  it("names no group when a Super Admin decided", () => {
    const html = renderToStaticMarkup(
      <ApprovalFeedbackCallout
        feedback={{
          kind: "REQUEST_CHANGES",
          reasonNote: "Fix address",
          decidedByName: "Super Admin",
          groupName: null,
          decidedAt: null,
          cycle: 1,
        }}
      />,
    );
    expect(html).toContain("by Super Admin");
    expect(html).not.toContain("Bank");
  });

  it("names the group when a group member decided", () => {
    const html = renderToStaticMarkup(
      <ApprovalFeedbackCallout
        feedback={{
          kind: "REJECTED",
          reasonNote: "Wrong owner",
          decidedByName: "Asha",
          groupName: "Bank",
          decidedAt: null,
          cycle: 1,
        }}
      />,
    );
    expect(html).toContain("by Asha (Bank Admin)");
  });

  it("shows both property and auction messages after both were sent back", () => {
    const workspace = approvalWorkspace();
    workspace.workspace.subjects.property.status = "CHANGES_REQUESTED";
    workspace.workspace.subjects.auction.status = "CHANGES_REQUESTED";
    workspace.approval!.approvalInProgress = false;
    workspace.approval!.returnedSubjects = ["PROPERTY", "AUCTION"];
    const item = (subjectKind: "PROPERTY" | "AUCTION", reasonNote: string) => ({
      kind: "REQUEST_CHANGES" as const,
      reasonNote,
      decidedByName: "Super Admin",
      groupName: null,
      decidedAt: null,
      cycle: workspace.workspace.cycle,
      subjectKind,
    });
    workspace.approval!.feedbackItems = [
      item("PROPERTY", "Fix the owner"),
      item("AUCTION", "Fix the reserve"),
    ];
    const html = renderToStaticMarkup(
      <WorkspaceSignoffsSidebar workspace={workspace} />,
    );
    expect(html).toContain("Fix the owner");
    expect(html).toContain("Fix the reserve");
  });

  it.each(["REQUEST_CHANGES", "REJECT"] as const)(
    "uses the existing confirmation colour for %s",
    (decision) => {
      const html = renderToStaticMarkup(
        <SubjectDecisionDialog
          workspace={approvalWorkspace()}
          onExit={vi.fn()}
          subjectKind="PROPERTY"
          decision={decision}
          open
          onOpenChange={vi.fn()}
        />,
      );
      expect(html).toContain(
        decision === "REJECT" ? "bg-reject" : "bg-brand",
      );
      expect(html).not.toContain("bg-warning-700");
    },
  );

  it.each(["properties", "auctions"])(
    "uses the catalogue header and record navigation from %s",
    (catalogue) => {
      const workspace = approvalWorkspace();
      const returnTo = `/admin/${catalogue}?tab=awaiting&city=Pune`;
      const html = renderToStaticMarkup(
        <PairedApprovalWizard
          workspace={workspace}
          permissions={["candidate:approve"]}
          groups={[]}
          referenceData={FALLBACK_OPERATIONS_REFERENCE_DATA}
          returnTo={returnTo}
          queueNav={{
            current: 2,
            total: 7,
            previousHref: "/previous",
            nextHref: "/next",
          }}
        />,
      );
      expect(html).toContain("<header");
      expect(html).toContain(
        catalogue === "auctions" ? "Auctions" : "Properties",
      );
      expect(html).toContain(workspace.reviewCase.reviewReference!);
      expect(html).toContain("2 of 7");
      expect(html).toContain('aria-label="Previous record"');
      expect(html).toContain('aria-label="Next record"');
      expect(html).toContain('href="/previous"');
      expect(html).toContain('href="/next"');
      expect(html).not.toContain("Back to Properties");
      expect(html).not.toContain("Back to Auctions");
    },
  );
  it("shows the compact review steps above the title in the review card", () => {
    const workspace = approvalWorkspace();
    workspace.mergedDraft.property!.title = "Individual House in Shankar Nagar";
    workspace.mergedDraft.property!.address!.city = "Durg";
    workspace.mergedDraft.property!.address!.state = "Chhattisgarh";
    workspace.mergedDraft.auction!.bankName = "Bank of Baroda";
    const html = renderToStaticMarkup(
      <PairedApprovalWizard
        workspace={workspace}
        permissions={["candidate:approve"]}
        groups={[]}
        referenceData={FALLBACK_OPERATIONS_REFERENCE_DATA}
        returnTo="/admin/properties?tab=awaiting"
      />,
    );
    expect(html).toMatch(/<h1[^>]*>Individual House in Shankar Nagar<\/h1>/);
    expect(html).toContain("Bank of Baroda · Durg, Chhattisgarh");
    expect(html.indexOf("Step 1 of 2")).toBeLessThan(html.indexOf("<h1"));
    expect(html).not.toContain("Review property &amp; auction");
  });
  it.each(["property", "auction"] as const)(
    "marks only the current %s step without implying approval",
    (step) => {
      const html = renderToStaticMarkup(<PairedApprovalStepBar step={step} />);
      expect(html.match(/aria-current="step"/g)).toHaveLength(1);
      expect(html).toContain(
        step === "property" ? "Step 1 of 2" : "Step 2 of 2",
      );
      expect(html).not.toContain("Property reviewed");
      expect(html).not.toContain("039855");
    },
  );
  it("does not invent approvers or cycle one for an unsubmitted workspace", () => {
    const workspace = approvalWorkspace();
    workspace.workspace.cycle = 0;
    const html = renderToStaticMarkup(
      <WorkspaceSignoffsSidebar workspace={workspace} />,
    );
    expect(html).toContain("No approval steps recorded");
    expect(html).toContain("Not submitted");
    expect(html).not.toContain("Bank Admin");
    expect(html).not.toContain("0 of 3");
    expect(html).not.toContain("Review cycle 1");
  });
  it("preserves display names and arbitrary backend group counts", () => {
    const workspace = approvalWorkspace();
    workspace.workspace.signoffs.current = ["Bank", "Risk Committee"].map(
      (name, index) => ({
        id: `step-${index}`,
        cycle: 1,
        level: index + 1,
        groupId: `group-${index}`,
        name,
        status: "PENDING",
        decidedById: null,
        decidedAt: null,
        reasonNote: null,
        matchesCurrentSubjects: false,
      }),
    );
    workspace.workspace.signoffs.total = 2;
    const html = renderToStaticMarkup(
      <WorkspaceSignoffsSidebar workspace={workspace} />,
    );
    expect(html).toContain("Bank Admin");
    expect(html).toContain("Risk Committee");
    expect(html).toContain("0 of 2");
    expect(html).not.toContain("Finance Admin");
    expect(html).toContain("separate Publish action");
  });
  it("does not invent property/auction references from IDs", () => {
    const workspace = approvalWorkspace();
    delete workspace.existingCatalogue;
    workspace.reviewCase.canonicalPropertyId = "random-property-uuid";
    workspace.workspace.subjects.property.subjectKey =
      "long-source-fingerprint-that-is-not-a-reference";
    const html = renderToStaticMarkup(
      <PairedApprovalWizard
        workspace={workspace}
        permissions={["*"]}
        groups={[{ id: "super", code: "SUPER_ADMIN", name: "Super Admin" }]}
        referenceData={FALLBACK_OPERATIONS_REFERENCE_DATA}
        returnTo="/admin/properties?tab=awaiting"
      />,
    );
    expect(html).not.toContain("PROP-RANDOM");
    expect(html).not.toContain("PROP-LONG-S");
    expect(html).not.toContain("AUC-SOURCE");
  });
});

describe("review action loading feedback", () => {
  it("shows a labelled indeterminate loading bar while work is pending", () => {
    const html = renderToStaticMarkup(
      <SaveOverlay state="saving" pendingLabel="Opening auction details…" />,
    );
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-label="Opening auction details…"');
    expect(html).not.toContain("aria-valuenow");
  });
  it.each(["idle", "saved"] as const)(
    "does not show pending progress for %s",
    (state) => {
      const html = renderToStaticMarkup(<SaveOverlay state={state} />);
      expect(html).not.toContain('role="progressbar"');
    },
  );
});
