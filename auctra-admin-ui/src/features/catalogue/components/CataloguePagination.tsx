import Link from "next/link";

type CataloguePaginationProps = {
  hrefFor: (cursor: string) => string;
  nextCursor: string | null;
  pageSize: number;
  total?: number;
  hasPrev: boolean;
  prevHref: string;
  offset?: number;
  itemCount?: number;
};

/** Previous / next using the cursor query param. */
export function CataloguePagination({
  hrefFor,
  nextCursor,
  pageSize,
  total,
  hasPrev,
  prevHref,
  offset,
  itemCount,
}: CataloguePaginationProps) {
  const count = itemCount ?? pageSize;
  const start = total === 0 ? 0 : (offset ?? 0) + 1;
  const end =
    total != null
      ? Math.min((offset ?? 0) + count, total)
      : (offset ?? 0) + count;
  const canGoNext = Boolean(nextCursor);

  return (
    <div className="mt-4 flex items-center justify-between gap-2">
      <p className="text-xs text-muted-foreground">
        {offset === undefined && total !== 0
          ? `Showing ${count} records`
          : total != null
            ? total === 0
              ? "0 records"
              : `Showing ${start}–${end} of ${total}`
            : `Showing up to ${pageSize} rows`}
      </p>
      {hasPrev || canGoNext ? (
        <div className="flex shrink-0 items-center gap-2">
          {hasPrev ? (
            <Link
              href={prevHref}
              scroll={false}
              className="inline-flex items-center justify-center rounded-lg border border-border px-3 py-1.5 text-sm font-medium text-foreground transition-colors hover:bg-muted"
            >
              Prev
            </Link>
          ) : null}
          {nextCursor ? (
            <Link
              href={hrefFor(nextCursor)}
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
