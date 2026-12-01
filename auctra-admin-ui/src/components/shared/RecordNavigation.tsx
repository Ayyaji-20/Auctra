"use client";

import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { RecordNavigation as Navigation } from "@/lib/navigation/record-navigation";
import { useNavigationProgress } from "@/components/shared/NavigationProgressBar";

type Props = {
  navigation: Navigation;
};

export function RecordNavigation({ navigation }: Props) {
  // Hook must be called unconditionally — before any early return.
  const startNavigation = useNavigationProgress(
    (state) => state.startNavigation,
  );

  if (navigation.current === null) {
    return null;
  }

  const { total, previousHref, nextHref } = navigation;

  const buttonClass =
    "flex size-8 items-center justify-center rounded-md " +
    "border border-ink-300 text-ink-700 transition-colors hover:bg-ink-50";

  return (
    <div className="flex items-center gap-2">
      {total !== null ? (
        <span className="whitespace-nowrap text-sm text-ink-500">
          {navigation.current
            ? `${navigation.current.toLocaleString("en-IN")} of ${total.toLocaleString("en-IN")}`
            : `${total.toLocaleString("en-IN")} matching records`}
        </span>
      ) : null}

      {previousHref ? (
        <Link
          href={previousHref}
          prefetch={false}
          onNavigate={() => startNavigation("previous")}
          className={buttonClass}
          aria-label="Previous record"
        >
          <ChevronLeft className="size-4" />
        </Link>
      ) : (
        <button
          disabled
          className={`${buttonClass} opacity-40`}
          aria-label="Previous record"
        >
          <ChevronLeft className="size-4" />
        </button>
      )}

      {nextHref ? (
        <Link
          href={nextHref}
          prefetch={false}
          onNavigate={() => startNavigation("next")}
          className={buttonClass}
          aria-label="Next record"
        >
          <ChevronRight className="size-4" />
        </Link>
      ) : (
        <button
          disabled
          className={`${buttonClass} opacity-40`}
          aria-label="Next record"
        >
          <ChevronRight className="size-4" />
        </button>
      )}
    </div>
  );
}
