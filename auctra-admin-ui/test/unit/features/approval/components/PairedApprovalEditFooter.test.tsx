import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PairedApprovalEditFooter } from "@/features/approval/components/PairedApprovalEditFooter";

const draft = vi.hoisted(() => ({
  editMode: false,
  pending: null as string | null,
  canSave: true,
  save: vi.fn(),
  cancelEdit: vi.fn(),
}));
vi.mock("@/features/review/components/ReviewDraftProvider", () => ({
  useReviewDraft: () => draft,
}));

beforeEach(() => {
  draft.editMode = false;
  draft.pending = null;
  draft.canSave = true;
  vi.clearAllMocks();
});

describe("paired approval edit footer", () => {
  it("does not show edit controls outside edit mode", () => {
    expect(
      renderToStaticMarkup(
        <PairedApprovalEditFooter step="property" onCancel={vi.fn()} />,
      ),
    ).toBe("");
  });
  it.each(["property", "auction"] as const)(
    "shows only Save and Cancel for the %s editor",
    (step) => {
      draft.editMode = true;
      const html = renderToStaticMarkup(
        <PairedApprovalEditFooter step={step} onCancel={vi.fn()} />,
      );
      expect(html).toContain(`Editing ${step}`);
      expect(html).toContain("Cancel edit");
      expect(html).toContain(">Save</button>");
      expect(html.match(/<button/g)).toHaveLength(2);
      expect(html).not.toContain("Save &amp; approve");
      expect(draft.save).not.toHaveBeenCalled();
    },
  );
  it("disables both buttons while Save is pending", () => {
    draft.editMode = true;
    draft.pending = "save";
    const html = renderToStaticMarkup(
      <PairedApprovalEditFooter step="auction" onCancel={vi.fn()} />,
    );
    expect(html).toContain("Saving…");
    expect(html.match(/disabled=""/g)).toHaveLength(2);
  });
  it("disables Save when the current subject is not editable", () => {
    draft.editMode = true;
    draft.canSave = false;
    const html = renderToStaticMarkup(
      <PairedApprovalEditFooter step="property" onCancel={vi.fn()} />,
    );
    expect(html.match(/disabled=""/g)).toHaveLength(1);
  });
});
