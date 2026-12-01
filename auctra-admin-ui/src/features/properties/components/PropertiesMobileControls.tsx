"use client";

import { CatalogFilterSelect } from "@/components/shared/CatalogFilterSelect";
import {
  FilterField,
  FilterSheet,
  MobileSearchForm,
  MobileSortForm,
  filterOptions,
} from "@/components/shared/MobileFilterControls";
import { getPropertiesCount } from "@/features/catalogue/count-actions";
import {
  toPropertySearch,
  type PropertyCatalogueParams,
} from "@/features/catalogue/lib/params";

const SORTS = [
  { value: "updatedAt", label: "Recently updated" },
  { value: "nextAuctionAt", label: "Upcoming auction" },
];

const ACTION = "/admin/properties";

type PropertiesMobileControlsProps = {
  params: PropertyCatalogueParams;
  total: number;
  cities: string[];
  banks: string[];
  propertyTypes: Array<{ code: string; label: string }>;
};

/** Mobile-first search and bottom-sheet controls for the property catalogue. */
export function PropertiesMobileControls({
  params,
  total,
  cities,
  banks,
  propertyTypes,
}: PropertiesMobileControlsProps) {
  const typeOptions = [
    { value: "", label: "All types" },
    ...propertyTypes.map((entry) => ({
      value: entry.code,
      label: entry.label,
    })),
  ];
  if (
    params.propertyType &&
    !propertyTypes.some((entry) => entry.code === params.propertyType)
  ) {
    typeOptions.unshift({
      value: params.propertyType,
      label: params.propertyType,
    });
  }
  const filters = {
    city: params.city,
    propertyType: params.propertyType,
    bankName: params.bankName,
  };

  return (
    <div className="mb-5 space-y-4 md:hidden">
      <div className="flex items-center gap-2">
        <MobileSearchForm
          action={ACTION}
          hidden={{ tab: params.tab, ...filters, sort: params.sort }}
          query={params.q}
          placeholder="Title, address, PROP reference"
          clearHref={toPropertySearch({ ...params, q: "", cursor: "" })}
        />
        <FilterSheet
          triggerLabel="Open property filters"
          action={ACTION}
          hidden={{ tab: params.tab, q: params.q }}
          total={total}
          count={getPropertiesCount}
          submitLabel={(count) =>
            count === 1 ? "Show 1 property" : `Show ${count} properties`
          }
          footerClassName="mt-auto grid grid-cols-2 gap-3 pt-2"
          cancelClassName="h-11 min-w-0 rounded-xl border border-ink-300 bg-white text-sm font-medium text-brand sm:text-base"
          submitClassName="flex h-11 min-w-0 items-center justify-center whitespace-nowrap rounded-xl bg-brand px-2 text-sm font-semibold text-white hover:bg-brand-hover disabled:opacity-75 sm:text-base"
        >
          {(preview) => (
            <>
              <FilterField label="City">
                <CatalogFilterSelect
                  id="mobile-property-city"
                  name="city"
                  label="City"
                  value={params.city}
                  options={filterOptions(cities, params.city, "All cities")}
                  className="w-full"
                  autoSubmit={false}
                  onChange={preview}
                />
              </FilterField>
              <FilterField label="Type">
                <CatalogFilterSelect
                  id="mobile-property-type"
                  name="propertyType"
                  label="Type"
                  value={params.propertyType}
                  options={typeOptions}
                  className="w-full"
                  autoSubmit={false}
                  onChange={preview}
                />
              </FilterField>
              <FilterField label="Bank">
                <CatalogFilterSelect
                  id="mobile-property-bank"
                  name="bankName"
                  label="Bank"
                  value={params.bankName}
                  options={filterOptions(banks, params.bankName, "All banks")}
                  className="w-full"
                  autoSubmit={false}
                  onChange={preview}
                />
              </FilterField>
              <FilterField label="Sort by">
                <CatalogFilterSelect
                  id="mobile-property-sort"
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
          properties
        </span>
        <MobileSortForm
          action={ACTION}
          hidden={{ tab: params.tab, q: params.q, ...filters }}
          id="mobile-property-sort-inline"
          label="Sort properties"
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
