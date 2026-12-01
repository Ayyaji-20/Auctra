import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Dialog } from "radix-ui";
import { PairPublicationDialogContent } from "@/features/properties/components/PairPublicationDialog";
const summary = {
  propertyTitle: "House in Pune",
  propertyReference: "PROP-000123",
  auction: { reference: "AUC-000456", startsAt: "2026-11-25T10:00:00Z" },
};
function render(
  options: {
    pending?: boolean;
    error?: string;
    update?: boolean;
    republish?: boolean;
  } = {},
) {
  return renderToStaticMarkup(
    <Dialog.Root open>
      <PairPublicationDialogContent
        summary={summary}
        pending={options.pending ?? false}
        error={options.error ?? null}
        update={options.update ?? false}
        republish={options.republish ?? false}
        onConfirm={vi.fn()}
        onClose={vi.fn()}
      />
    </Dialog.Root>,
  );
}
describe("combined publication confirmation", () => {
  it("asks to publish the property and auction together", () => {
    const html = render();
    expect(html).toContain("Publish property &amp; auction?");
    expect(html).toContain('role="dialog"');
  });
  it("disables confirmation and cancellation while the single request is pending", () => {
    const html = render({ pending: true });
    expect(html).toContain('aria-busy="true"');
    expect(html.match(/disabled=""/g)).toHaveLength(2);
    expect(html).toContain("Publishing…");
  });
  it("keeps the failure visible with an explicit retry action", () => {
    const html = render({
      error: "The approval changed. Reload before publishing.",
    });
    expect(html).toContain('role="alert"');
    expect(html).toContain("The approval changed. Reload before publishing.");
    expect(html).toContain("Retry publication");
    expect(html).not.toContain("disabled=");
  });
  it("distinguishes approved updates and republishing", () => {
    expect(render({ update: true })).toContain("Publish the approved changes");
    expect(render({ republish: true })).toContain(
      "Republish property &amp; auction?",
    );
  });
});
