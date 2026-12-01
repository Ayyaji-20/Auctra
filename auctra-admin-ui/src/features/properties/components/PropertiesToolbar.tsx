import { CatalogFilterSelect } from "@/components/shared/CatalogFilterSelect";
import type { PropertyCatalogueParams } from "@/features/catalogue/lib/params";

const SORTS = [
  { value: "updatedAt", label: "Recently updated" },
  { value: "nextAuctionAt", label: "Upcoming auction" },
];



type PropertiesToolbarProps = {
  params: PropertyCatalogueParams;
  cities?: string[];
  banks?: string[];
  propertyTypes?: Array<{ code: string; label: string }>;
  className?: string;
};

function withSelected(
  options: string[],
  selected: string,
  allLabel: string,
) {
  const values = [...new Set(options.filter(Boolean))];
  if (selected && !values.includes(selected)) {
    values.unshift(selected);
  }
  return [
    { value: "", label: allLabel },
    ...values.map((value) => ({ value, label: value })),
  ];
}

/** GET form — only catalogue API filters (q, city, type, bank, website, sort). */
export function PropertiesToolbar({
  params,
  cities = [],
  banks = [],
  propertyTypes = [],
  className,
}: PropertiesToolbarProps) {
  const typeOptions = [
    { value: "", label: "Type · All" },
    ...propertyTypes.map((entry) => ({
      value: entry.code,
      label: entry.label,
    })),
  ];
  if (
    params.propertyType &&
    !propertyTypes.some((entry) => entry.code === params.propertyType)
  ) {
    typeOptions.push({ value: params.propertyType, label: params.propertyType });
  }

  /** Tabs already pin website state except All. Case tabs are review-queue only. */
  const isCaseTab = params.tab === "awaiting" || params.tab === "rejected";
  const showTypeFilter = !isCaseTab;

  return (
    <form
      action="/admin/properties"
      method="get"
      className={className ? `flex flex-col gap-3 ${className}` : "flex flex-col gap-3"}
    >
      {params.q ? <input type="hidden" name="q" value={params.q} /> : null}
      {params.tab && params.tab !== "all" ? <input type="hidden" name="tab" value={params.tab} /> : null}
      {("desk" in params && params.desk && params.desk !== "all") ? <input type="hidden" name="desk" value={params.desk as string} /> : null}
      <div className="flex w-full flex-wrap items-center gap-2 md:flex-nowrap">

        <CatalogFilterSelect
          id="property-city"
          name="city"
          label="City"
          value={params.city}
          options={withSelected(cities, params.city, "City · All")}
          className="min-w-[9.5rem] flex-1 md:min-w-0"
          autoSubmit={false}
        />
        {showTypeFilter ? (
          <CatalogFilterSelect
            id="property-type"
            name="propertyType"
            label="Type"
            value={params.propertyType}
            options={typeOptions}
            className="min-w-[9.5rem] flex-1 md:min-w-0"
            autoSubmit={false}
          />
        ) : null}
        <CatalogFilterSelect
          id="property-bank"
          name="bankName"
          label="Bank"
          value={params.bankName}
          options={withSelected(banks, params.bankName, "Bank · All")}
          className="min-w-[10rem] flex-1 md:min-w-0"
          autoSubmit={false}
        />

        <CatalogFilterSelect
          id="property-sort"
          name="sort"
          label="Sort"
          value={params.sort}
          options={SORTS}
          className="min-w-[12rem] flex-1 md:flex-initial md:min-w-[12rem]"
        />
        <div className="flex w-full shrink-0 items-center justify-between gap-2 md:w-auto">
          <a
            href={`/admin/properties${params.tab && params.tab !== "all" ? `?tab=${params.tab}` : ""}`}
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
