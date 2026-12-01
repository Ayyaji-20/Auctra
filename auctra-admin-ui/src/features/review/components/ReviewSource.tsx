import { ExternalLink } from "lucide-react";
import { formatReceived } from "@/features/review/lib/format";
import { resolveListingUrl } from "@/features/review/lib/source-url";
import type { ReviewCaseDetail } from "@/lib/api/types/review";

type ReviewSourceProps = {
  detail: ReviewCaseDetail;
};

/** Source panel labels match mock 11: Portal, Listing ID, Scraped. */
export function ReviewSource({ detail }: ReviewSourceProps) {
  const source = detail.source;
  const portal = source?.sourceCode?.trim() || null;
  const listingId = source?.sourcePropertyId?.trim() || null;
  const scrapedAt = source?.observedAt ?? null;
  const sourceUrl = resolveListingUrl({
    sourceCode: source?.sourceCode,
    sourceUrl: source?.sourceUrl,
    sourcePropertyId: source?.sourcePropertyId,
  });
  const hasSource = portal || listingId || scrapedAt;

  if (!hasSource) {
    return null;
  }

  return (
    <section className="rounded-xl border border-border bg-card p-4">
      <h3 className="text-sm font-semibold">Source</h3>
      <dl className="mt-3 grid grid-cols-[7.75rem_minmax(0,1fr)] items-start gap-x-3 gap-y-2 text-sm">
        {portal ? (
          <>
            <dt className="text-ink-500">Portal</dt>
            <dd className="text-right font-medium break-all text-ink-800">
              {portal}
            </dd>
          </>
        ) : null}
        {listingId ? (
          <>
            <dt className="text-ink-500">Listing ID</dt>
            <dd className="text-right font-medium break-all text-ink-800">
              {listingId}
            </dd>
          </>
        ) : null}
        {scrapedAt ? (
          <>
            <dt className="text-ink-500">Scraped</dt>
            <dd className="text-right font-medium text-ink-800">
              {formatReceived(scrapedAt)}
            </dd>
          </>
        ) : null}
      </dl>
      {sourceUrl && portal ? (
        <a
          href={sourceUrl}
          target="_blank"
          rel="noreferrer"
          className="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-ink-800 underline-offset-2 hover:underline"
        >
          Open listing on {portal}
          <ExternalLink className="size-3.5" />
        </a>
      ) : null}
    </section>
  );
}
