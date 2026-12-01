"use client";

import type { MouseEvent } from "react";
import { useRouter } from "next/navigation";
import { useNavigationProgress } from "@/components/shared/NavigationProgressBar";

export function handleRecordRowClick(
  event: MouseEvent<HTMLElement>,
  href: string,
  navigate: (href: string) => void,
) {
  const target = event.target as HTMLElement | null;
  if (
    event.defaultPrevented ||
    target?.closest(
      "a, button, input, textarea, select, [data-prevent-row-click]",
    )
  )
    return;
  if (window.getSelection()?.toString().trim()) return;
  if (event.metaKey || event.ctrlKey) {
    window.open(href, "_blank");
    return;
  }
  navigate(href);
}

export function useRecordNavigation() {
  const router = useRouter();
  const startNavigation = useNavigationProgress(
    (state) => state.startNavigation,
  );
  function navigate(href: string) {
    startNavigation("record");
    router.push(href);
  }
  return {
    onRowClick: (event: MouseEvent<HTMLElement>, href: string) =>
      handleRecordRowClick(event, href, navigate),
    onNavigate: () => startNavigation("record"),
  };
}
