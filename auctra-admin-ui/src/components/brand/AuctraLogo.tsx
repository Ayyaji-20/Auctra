import { AUCTRA_MARK_PATH } from "@/components/brand/auctra-mark";
import { cn } from "cn";

type AuctraLogoProps = {
  className?: string;
  markClassName?: string;
  wordmarkClassName?: string;
};

/** Renders the A-mark and AUCTRA wordmark used on brand surfaces. */
export function AuctraLogo({
  className,
  markClassName,
  wordmarkClassName,
}: AuctraLogoProps) {
  return (
    <div className={cn("flex items-center gap-3", className)}>
      <svg
        aria-hidden="true"
        viewBox="0 0 32 32"
        className={cn("size-8 shrink-0", markClassName)}
      >
        <path d={AUCTRA_MARK_PATH} fill="currentColor" />
      </svg>
      <span
        className={cn(
          "text-xl font-semibold tracking-[0.22em] text-current",
          wordmarkClassName
        )}
      >
        AUCTRA
      </span>
    </div>
  );
}
