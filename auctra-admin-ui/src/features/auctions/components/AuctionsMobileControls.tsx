"use client";

import { CatalogFilterSelect } from "@/components/shared/CatalogFilterSelect";
import {
  FilterField,
  FilterSheet,
  MobileSearchForm,
  MobileSortForm,
  filterOptions,
} from "@/components/shared/MobileFilterControls";
import { getAuctionsCount } from "@/features/catalogue/count-actions";
import {
  toAuctionSearch,
  type AuctionCatalogueParams,
} from "@/features/catalogue/lib/params";
import type { ReferenceOption } from "@/lib/reference-data";
import { Input } from "@/components/ui/input";

const SORTS = [
  { value: "auctionStartsAt", label: "Upcoming first" },
  { value: "updatedAt", label: "Recently updated" },
];

const ACTION = "/admin/auctions";

type AuctionsMobileControlsProps = {
  params: AuctionCatalogueParams;
  total: number;
  cities: string[];
  banks: string[];
  platforms: Array<{ code: string; label: string }>;
  auctionStatuses: ReferenceOption[];
};

export function AuctionsMobileControls({
  params,
  total,
  cities,
  banks,
  platforms,
  auctionStatuses,
}: AuctionsMobileControlsProps) {
  const platformOptions = [
    { value: "", label: "All" },
    ...platforms.map((entry) => ({ value: entry.code, label: entry.label })),
  ];
  if (
    params.platform &&
    !platforms.some((entry) => entry.code === params.platform)
  ) {
    platformOptions.push({ value: params.platform, label: params.platform });
  }
  const filters = {
    auctionDateFrom: params.auctionDateFrom,
    auctionDateTo: params.auctionDateTo,
    city: params.city,
    bankName: params.bankName,
    platform: params.platform,
    status: params.status,
  };

  return (
    <div className="mb-5 space-y-4 md:hidden">
      <div className="flex items-center gap-2">
        <MobileSearchForm
          action={ACTION}
          hidden={{ tab: params.tab, ...filters, sort: params.sort }}
          query={params.q}
          placeholder="Search auction, property, bank"
          clearHref={toAuctionSearch({ ...params, q: "", cursor: "" })}
        />
        <FilterSheet
          triggerLabel="Open auction filters"
          action={ACTION}
          hidden={{ tab: params.tab, q: params.q }}
          total={total}
          count={getAuctionsCount}
          submitLabel={(count) =>
            count === 1 ? "Show 1 auction" : `Show ${count} auctions`
          }
          maxHeightClassName="max-h-[85dvh]"
          footerClassName="mt-auto grid grid-cols-2 gap-3 pt-2"
          cancelClassName="h-11 min-w-0 rounded-xl border border-ink-300 bg-white text-sm font-medium text-brand sm:text-base"
          submitClassName="flex h-11 min-w-0 items-center justify-center whitespace-nowrap rounded-xl bg-brand px-2 text-sm font-semibold text-white hover:bg-brand-hover disabled:opacity-75 sm:text-base"
        >
          {(preview) => (
            <>
              <div className="grid grid-cols-2 gap-4">
                <FilterField label="Date From">
                  <Input
                    type="date"
                    name="auctionDateFrom"
                    defaultValue={params.auctionDateFrom}
                    onChange={preview}
                    className="h-9 w-full bg-white text-sm"
                  />
                </FilterField>
                <FilterField label="Date To">
                  <Input
                    type="date"
                    name="auctionDateTo"
                    defaultValue={params.auctionDateTo}
                    onChange={preview}
                    className="h-9 w-full bg-white text-sm"
                  />
                </FilterField>
              </div>
              <FilterField label="Bank">
                <CatalogFilterSelect
                  id="mobile-auction-bank"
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
                  id="mobile-auction-city"
                  name="city"
                  label="City"
                  value={params.city}
                  options={filterOptions(cities, params.city, "All cities")}
                  className="w-full"
                  autoSubmit={false}
                  onChange={preview}
                />
              </FilterField>
              <FilterField label="Platform">
                <CatalogFilterSelect
                  id="mobile-auction-platform"
                  name="platform"
                  label="Platform"
                  value={params.platform}
                  options={platformOptions}
                  className="w-full"
                  autoSubmit={false}
                  onChange={preview}
                />
              </FilterField>
              <FilterField label="Auction status">
                <CatalogFilterSelect
                  id="mobile-auction-status"
                  name="status"
                  label="Auction status"
                  value={params.status}
                  options={[
                    { value: "", label: "All statuses" },
                    ...auctionStatuses.map((item) => ({
                      value: item.code,
                      label: item.label,
                    })),
                  ]}
                  className="w-full"
                  autoSubmit={false}
                  onChange={preview}
                />
              </FilterField>
              <FilterField label="Sort by">
                <CatalogFilterSelect
                  id="mobile-auction-sort"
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
      <div className="flex min-w-0 items-center justify-between gap-2 px-1 text-sm text-ink-500">
        <span className="shrink-0 whitespace-nowrap">
          <strong className="font-semibold text-brand">{total}</strong>{" "}
          auctions
        </span>
        <MobileSortForm
          action={ACTION}
          hidden={{ tab: params.tab, q: params.q, ...filters }}
          id="mobile-auction-sort-inline"
          label="Sort auctions"
          value={params.sort}
          options={SORTS}
          className="flex min-w-0 flex-1 items-center justify-end gap-1.5"
          labelClassName="shrink-0 text-ink-700"
          selectClassName="min-w-0 flex-1"
        />
      </div>
    </div>
  );
}
