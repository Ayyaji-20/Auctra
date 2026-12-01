"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { cn } from "cn";

function scrolls(element: Element): element is HTMLElement {
  const overflowY = getComputedStyle(element).overflowY;
  return (
    element instanceof HTMLElement &&
    (overflowY === "auto" || overflowY === "scroll")
  );
}

/** The pane that actually scrolls: a sibling body on desktop, the whole record on mobile. */
function contentScroller(footer: HTMLElement): HTMLElement | null {
  let sibling = footer.previousElementSibling;
  while (sibling) {
    if (scrolls(sibling)) {
      return sibling;
    }
    sibling = sibling.previousElementSibling;
  }
  const parent = footer.parentElement;
  return parent && scrolls(parent) ? parent : null;
}

/**
 * Bottom action bar that stays fixed. A wheel or touch that starts on the bar
 * scrolls the content pane above it instead of moving the bar with the page.
 */
export function PinnedActionBar({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const footer = ref.current;
    if (!footer) {
      return;
    }

    const onWheel = (event: WheelEvent) => {
      const scroller = contentScroller(footer);
      if (!scroller) {
        return;
      }
      scroller.scrollTop += event.deltaY;
      event.preventDefault();
    };

    let lastY = 0;
    const onTouchStart = (event: TouchEvent) => {
      lastY = event.touches[0]?.clientY ?? 0;
    };
    const onTouchMove = (event: TouchEvent) => {
      const scroller = contentScroller(footer);
      const y = event.touches[0]?.clientY;
      if (!scroller || y == null) {
        return;
      }
      scroller.scrollTop += lastY - y;
      lastY = y;
      event.preventDefault();
    };

    footer.addEventListener("wheel", onWheel, { passive: false });
    footer.addEventListener("touchstart", onTouchStart, { passive: true });
    footer.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => {
      footer.removeEventListener("wheel", onWheel);
      footer.removeEventListener("touchstart", onTouchStart);
      footer.removeEventListener("touchmove", onTouchMove);
    };
  }, []);

  return (
    <div
      ref={ref}
      className={cn(
        "sticky bottom-0 z-20 mt-auto shrink-0 touch-none md:mt-0 md:static md:bottom-auto md:z-auto",
        className,
      )}
    >
      {children}
    </div>
  );
}
