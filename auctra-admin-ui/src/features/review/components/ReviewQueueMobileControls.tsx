"use client";

import { totalLabel } from "@/lib/ui/total-label";
import { CatalogFilterSelect } from "@/components/shared/CatalogFilterSelect";
import {
  FilterField,
  FilterSheet,
  MobileSearchForm,
  MobileSortForm,
  filterOptions,
} from "@/components/shared/MobileFilterControls";
import { getReviewQueueCount } from "@/features/review/count-action";
import { toQueueSearch, type ReviewQueueParams } from "@/features/review/lib/queue-params";
import type { SourceOption } from "@/lib/api/resources/sources";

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
  { value: "", label: "Newest opened" },
  { value: "auctionStartsAt", label: "Auction date" },
];

const ACTION = "/admin/review";

type ReviewQueueMobileControlsProps = {
  params: ReviewQueueParams;
  total: number;
  totalCapped?: boolean;
  sources: SourceOption[];
  cities: string[];
  banks: string[];
};

export function ReviewQueueMobileControls({
  params,
  total,
  totalCapped,
  sources,
  cities,
  banks,
}: ReviewQueueMobileControlsProps) {
  const sourceOptions = [
    { value: "", label: "All sources" },
    ...sources.map((source) => ({ value: source.id, label: source.code })),
  ];
  const queue = params.view
    ? { view: params.view }
    : params.inbox
      ? { inbox: params.inbox }
      : { status: params.status };
  const filters = {
    sourceId: params.sourceId,
    bankName: params.bankName,
    city: params.city,
    checks: params.checks,
    caseType: params.caseType,
  };

  return (
    <div className="mb-5 space-y-4 md:hidden">
      <div className="flex items-center gap-2">
        <MobileSearchForm
          action={ACTION}
          hidden={{ ...queue, ...filters, sort: params.sort }}
          query={params.q}
          placeholder="Reference, address, bank"
          clearHref={toQueueSearch({ ...params, q: "", cursor: "" })}
        />
        <FilterSheet
          triggerLabel="Open queue filters"
          action={ACTION}
          hidden={{ ...queue, q: params.q, caseType: params.caseType }}
          total={totalLabel(total, totalCapped)}
          count={getReviewQueueCount}
          submitLabel={(count) =>
            count === "1" ? "Show 1 case" : `Show ${count} cases`
          }
          footerClassName="mt-auto grid grid-cols-[8rem_1fr] gap-4 pt-2"
          cancelClassName="h-11 rounded-xl border border-ink-300 bg-white text-base font-medium text-brand"
          submitClassName="h-11 rounded-xl bg-brand px-4 text-base font-semibold text-white hover:bg-brand-hover disabled:opacity-75"
        >
          {(preview) => (
            <>
              <FilterField label="Source">
                <CatalogFilterSelect
                  id="mobile-review-source"
                  name="sourceId"
                  label="Source"
                  value={params.sourceId}
                  options={sourceOptions}
                  className="w-full"
                  autoSubmit={false}
                  onChange={preview}
                />
              </FilterField>
              <FilterField label="Bank">
                <CatalogFilterSelect
                  id="mobile-review-bank"
                  name="bankName"
                  label="Bank"
                  value={params.bankName}
                  options={filterOptions(banks, params.bankName, "All banks")}
                  className="w-full"
                  autoSubmit={false}
                  onChange={preview}
                />
              </FilterField>
              <FilterField label="City">
                <CatalogFilterSelect
                  id="mobile-review-city"
                  name="city"
                  label="City"
                  value={params.city}
                  options={filterOptions(cities, params.city, "All cities")}
                  className="w-full"
                  autoSubmit={false}
                  onChange={preview}
                />
              </FilterField>
              <div className="grid grid-cols-2 gap-4">
                <FilterField label="Checks">
                  <CatalogFilterSelect
                    id="mobile-review-checks"
                    name="checks"
                    label="Checks"
                    value={params.checks}
                    options={CHECKS}
                    className="w-full"
                    autoSubmit={false}
                    onChange={preview}
                  />
                </FilterField>
              </div>
              <FilterField label="Sort by">
                <CatalogFilterSelect
                  id="mobile-review-sort"
                  name="sort"
                  label="Sort by"
                  value={params.sort}
                  options={SORTS}
                  className="w-full"
                  autoSubmit={false}
                  onChange={preview}
                />
              </FilterField>
            </>
          )}
        </FilterSheet>
      </div>
      <div className="flex items-center justify-between px-1 text-sm text-ink-500">
        <span>
          <strong className="font-semibold text-brand">
            {totalLabel(total, totalCapped)}
          </strong>{" "}
          cases
        </span>
        <MobileSortForm
          action={ACTION}
          hidden={{ ...queue, q: params.q, ...filters }}
          id="mobile-review-sort-inline"
          label="Sort cases"
          value={params.sort}
          options={SORTS}
          className="relative flex items-center"
          labelClassName="mr-2 text-ink-700"
          selectClassName="w-[12.5rem]"
        />
      </div>
    </div>
  );
}
