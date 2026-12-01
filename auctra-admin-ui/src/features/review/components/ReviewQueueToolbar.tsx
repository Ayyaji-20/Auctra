import type { ReviewQueueParams } from "@/features/review/lib/queue-params";
import type { SourceOption } from "@/lib/api/resources/sources";
import { CatalogFilterSelect } from "@/components/shared/CatalogFilterSelect";

/**
 * Checks map to API boolean filters (hasBlockingIssues / hasWarnings /
 * hasPossibleDuplicate) — not an enum; keep documented here (M1).
 */
const CHECKS = [
  { value: "", label: "Checks · All" },
  { value: "blocking", label: "Has blocking issues" },
  { value: "warnings", label: "Has warnings" },
  { value: "duplicate", label: "Possible duplicate" },
  { value: "clean", label: "Clean only" },
  { value: "update", label: "Updates only" },
  { value: "new", label: "New only" },
];

const SORTS = [
  { value: "", label: "Sort · Newest opened" },
  { value: "auctionStartsAt", label: "Auction date, soonest" },
];

type ReviewQueueToolbarProps = {
  params: ReviewQueueParams;
  sources: SourceOption[];
  cities: string[];
  banks: string[];
};

/** GET form — search and filters backed by operations_review Elasticsearch. */
export function ReviewQueueToolbar({
  params,
  sources,
  cities,
  banks,
}: ReviewQueueToolbarProps) {
  const cityOptions = uniqueOption(cities, params.city);
  const bankOptions = uniqueOption(banks, params.bankName);

  return (
    <form action="/admin/review" method="get" className="flex w-full min-w-0 flex-col gap-3">
      {params.view ? (
        <input type="hidden" name="view" value={params.view} />
      ) : params.inbox ? (
        <input type="hidden" name="inbox" value={params.inbox} />
      ) : (
        <input type="hidden" name="status" value={params.status} />
      )}
      {params.q ? <input type="hidden" name="q" value={params.q} /> : null}
      <div className="flex w-full flex-wrap items-center gap-2 md:flex-nowrap">
        <CatalogFilterSelect
          id="review-source"
          name="sourceId"
          label="Source"
          value={params.sourceId}
          options={[{ value: "", label: "Source · All" }, ...sources.map((source) => ({
            value: source.id,
            label: source.code,
          }))]}
          className="min-w-[9.5rem] flex-1 md:min-w-0"
          autoSubmit={false}
        />
        <CatalogFilterSelect
          id="review-bank"
          name="bankName"
          label="Bank"
          value={params.bankName}
          options={[{ value: "", label: "Bank · All" }, ...bankOptions]}
          className="min-w-[9.5rem] flex-1 md:min-w-0"
          autoSubmit={false}
        />
        <CatalogFilterSelect
          id="review-city"
          name="city"
          label="City"
          value={params.city}
          options={[{ value: "", label: "City · All" }, ...cityOptions]}
          className="min-w-[9.5rem] flex-1 md:min-w-0"
          autoSubmit={false}
        />
        <CatalogFilterSelect
          id="review-checks"
          name="checks"
          label="Checks"
          value={params.checks}
          options={CHECKS}
          className="min-w-[10rem] flex-1 md:min-w-0"
          autoSubmit={false}
        />
        <CatalogFilterSelect
          id="review-sort"
          name="sort"
          label="Sort"
          value={params.sort}
          options={SORTS}
          className="min-w-[13rem] flex-1 md:flex-initial md:min-w-[13rem]"
        />
        <div className="flex w-full shrink-0 items-center justify-between gap-2 md:w-auto">
          <a
            href={`/admin/review${params.view ? `?view=${params.view}` : params.inbox ? `?inbox=${params.inbox}` : params.status ? `?status=${params.status}` : ""}`}
            className="flex h-9 flex-1 md:flex-none items-center justify-center rounded-full px-4 text-sm font-medium text-ink-600 hover:bg-ink-100 md:w-auto"
          >
            Clear
          </a>
          <button
            type="submit"
            className="h-9 flex-1 md:flex-none rounded-full bg-brand px-4 text-sm font-medium text-white hover:bg-brand-hover md:w-auto"
          >
            Apply
          </button>
        </div>
      </div>
    </form>
  );
}

function uniqueOption(values: string[], selected: string) {
  const options = [...new Set(values.filter(Boolean))];
  if (selected && !options.includes(selected)) {
    options.unshift(selected);
  }
  return options.map((value) => ({ value, label: value }));
}
