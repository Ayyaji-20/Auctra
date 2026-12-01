import { Label } from "@/components/ui/label";
import { cn } from "cn";
import { CatalogFilterSelect } from "@/components/shared/CatalogFilterSelect";
import type { AuctionCatalogueParams } from "@/features/catalogue/lib/params";
import type { ReferenceOption } from "@/lib/reference-data";

const SORTS = [
  { value: "auctionStartsAt", label: "Upcoming first" },
  { value: "updatedAt", label: "Recently updated" },
];

type AuctionsToolbarProps = {
  params: AuctionCatalogueParams;
  cities?: string[];
  banks?: string[];
  platforms?: Array<{ code: string; label: string }>;
  auctionStatuses?: ReferenceOption[];
  className?: string;
};

function withSelected(options: string[], selected: string, allLabel: string) {
  const values = [...new Set(options.filter(Boolean))];
  if (selected && !values.includes(selected)) {
    values.unshift(selected);
  }
  return [
    { value: "", label: allLabel },
    ...values.map((value) => ({ value, label: value })),
  ];
}

/** GET form — auction catalogue filters stay in the URL (backend-supported only). */
export function AuctionsToolbar({
  params,
  cities = [],
  banks = [],
  platforms = [],
  auctionStatuses = [],
  className,
}: AuctionsToolbarProps) {
  const platformOptions = [
    { value: "", label: "Platform · All" },
    ...platforms.map((entry) => ({
      value: entry.code,
      label: entry.label,
    })),
  ];
  if (
    params.platform &&
    !platforms.some((entry) => entry.code === params.platform)
  ) {
    platformOptions.push({ value: params.platform, label: params.platform });
  }

  return (
    <form
      action="/admin/auctions"
      method="get"
      className={cn("flex flex-col gap-3", className)}
    >
      {params.q ? <input type="hidden" name="q" value={params.q} /> : null}
      {params.tab && params.tab !== "all" ? (
        <input type="hidden" name="tab" value={params.tab} />
      ) : null}
      {"desk" in params && params.desk && params.desk !== "all" ? (
        <input type="hidden" name="desk" value={params.desk as string} />
      ) : null}
      <div className="flex w-full flex-wrap items-center gap-2 md:flex-nowrap">
        <div className="min-w-[10.5rem] flex-1 md:min-w-0">
          <Label htmlFor="auction-date-from" className="sr-only">
            Auction date from
          </Label>
          <input
            id="auction-date-from"
            name="auctionDateFrom"
            type="date"
            defaultValue={params.auctionDateFrom.slice(0, 10)}
            className="h-9 w-full rounded-lg border border-ink-300 bg-white px-2 text-sm text-ink-800"
          />
        </div>
        <div className="min-w-[10.5rem] flex-1 md:min-w-0">
          <Label htmlFor="auction-date-to" className="sr-only">
            Auction date to
          </Label>
          <input
            id="auction-date-to"
            name="auctionDateTo"
            type="date"
            defaultValue={params.auctionDateTo.slice(0, 10)}
            min={params.auctionDateFrom.slice(0, 10) || undefined}
            className="h-9 w-full rounded-lg border border-ink-300 bg-white px-2 text-sm text-ink-800"
          />
        </div>
        <CatalogFilterSelect
          id="auction-bank"
          name="bankName"
          label="Bank"
          value={params.bankName}
          options={withSelected(banks, params.bankName, "Bank · All")}
          className="min-w-[9.5rem] flex-1 md:min-w-0"
          autoSubmit={false}
        />
        <CatalogFilterSelect
          id="auction-city"
          name="city"
          label="City"
          value={params.city}
          options={withSelected(cities, params.city, "City · All")}
          className="min-w-[9.5rem] flex-1 md:min-w-0"
          autoSubmit={false}
        />
        <CatalogFilterSelect
          id="auction-platform"
          name="platform"
          label="Platform"
          value={params.platform}
          options={platformOptions}
          className="min-w-[10rem] flex-1 md:min-w-0"
          autoSubmit={false}
        />
        <CatalogFilterSelect
          id="auction-status"
          name="status"
          label="Auction status"
          value={params.status}
          options={[
            { value: "", label: "Auction status · All" },
            ...auctionStatuses.map((item) => ({
              value: item.code,
              label: item.label,
            })),
          ]}
          className="min-w-[10rem] flex-1 md:min-w-0"
          autoSubmit={false}
        />
        <CatalogFilterSelect
          id="auction-sort"
          name="sort"
          label="Sort"
          value={params.sort}
          options={SORTS}
          className="min-w-[12rem] flex-1 md:flex-initial md:min-w-[12rem]"
        />
        <div className="flex w-full shrink-0 items-center justify-between gap-2 md:w-auto">
          <a
            href={`/admin/auctions${params.tab && params.tab !== "all" ? `?tab=${params.tab}` : ""}`}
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
