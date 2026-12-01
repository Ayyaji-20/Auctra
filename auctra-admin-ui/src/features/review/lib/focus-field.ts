import type { ReviewDraftValues } from "@/features/review/lib/draft";

/** The ancestor that actually scrolls. Class names like `md:overflow-y-auto` do not match `.overflow-y-auto`, and a node can keep that class while a breakpoint sets `overflow: hidden`. */
function scrollableAncestor(element: HTMLElement): HTMLElement | null {
  let current = element.parentElement;
  while (current) {
    const overflowY = getComputedStyle(current).overflowY;
    const canScroll =
      overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay";
    if (canScroll && current.scrollHeight > current.clientHeight + 1) {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

/** Scrolls a review form field into the middle of its scroll area and focuses its control. */
export function focusReviewField(field: keyof ReviewDraftValues) {
  const fieldElement = document.getElementById(`review-field-${field}`);
  if (!fieldElement) return;
  const control = fieldElement.querySelector<HTMLElement>(
    "input:not([disabled]), select:not([disabled]), textarea:not([disabled])",
  );

  const scrollParent = scrollableAncestor(fieldElement);
  if (scrollParent) {
    const parentRect = scrollParent.getBoundingClientRect();
    const childRect = fieldElement.getBoundingClientRect();
    scrollParent.scrollTo({
      top:
        scrollParent.scrollTop +
        (childRect.top - parentRect.top) -
        parentRect.height / 2 +
        childRect.height / 2,
      behavior: "smooth",
    });
  } else {
    fieldElement.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  if (control) {
    setTimeout(() => control.focus({ preventScroll: true }), 500);
  }
}
