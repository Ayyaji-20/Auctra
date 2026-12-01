import Link from "next/link";
import type { ReviewQueueParams } from "@/features/review/lib/queue-params";
import { totalLabel } from "@/lib/ui/total-label";
import {
  nextQueuePageHref,
  previousQueuePageHref,
  queuePageStart,
} from "@/features/review/lib/queue-params";

type ReviewQueuePaginationProps = {
  params: ReviewQueueParams;
  nextCursor: string | null;
  pageSize: number;
  total?: number;
  totalCapped?: boolean;
};

/** Previous / next using opaque API cursors + a trail for going back. */
export function ReviewQueuePagination({
  params,
  nextCursor,
  pageSize,
  total,
  totalCapped,
}: ReviewQueuePaginationProps) {
  const pageStart = queuePageStart(params, pageSize);
  const hasPrev = Boolean(params.cursor);
  const shownEnd = pageStart + pageSize;
  // Cursors are opaque search positions; only the API can hand out the next one.
  const canGoNext = Boolean(nextCursor);

  return (
    <div className="mt-4 flex items-center justify-between gap-2">
      <p className="text-xs text-muted-foreground">
        {total != null
          ? `Showing ${pageStart + 1}–${totalCapped ? shownEnd : Math.min(shownEnd, total)} of ${totalLabel(total, totalCapped)}`
          : `Showing ${pageStart + 1}–${shownEnd}`}
      </p>
      {hasPrev || canGoNext ? (
        <div className="flex shrink-0 items-center gap-2">
          {hasPrev ? (
            <Link
              href={previousQueuePageHref(params)}
              scroll={false}
              className="inline-flex items-center justify-center rounded-lg border border-border px-3 py-1.5 text-sm font-medium text-foreground transition-colors hover:bg-muted"
            >
              Prev
            </Link>
          ) : null}
          {canGoNext && nextCursor ? (
            <Link
              href={nextQueuePageHref(params, nextCursor)}
              scroll={false}
              className="inline-flex items-center justify-center rounded-lg border border-border px-3 py-1.5 text-sm font-medium text-foreground transition-colors hover:bg-muted"
            >
              Next
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
