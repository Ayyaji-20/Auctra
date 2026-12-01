"use client";

import { useState, useEffect } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Search, X } from "lucide-react";

type ListingSearchConfig = {
  action: string;
  placeholder: string;
  preserve: readonly string[];
};

const CONFIGS: Record<string, ListingSearchConfig> = {
  "/admin/review": {
    action: "/admin/review",
    placeholder: "Search reference, address, bank...",
    preserve: [
      "view",
      "inbox",
      "status",
      "sourceId",
      "bankName",
      "city",
      "checks",
      "caseType",
      "sort",
    ],
  },
  "/admin/properties": {
    action: "/admin/properties",
    placeholder: "Search title, address, PROP reference...",
    preserve: ["tab", "city", "propertyType", "bankName", "websiteState", "sort", "desk"],
  },
  "/admin/auctions": {
    action: "/admin/auctions",
    placeholder: "Search auction, property, bank...",
    preserve: [
      "tab",
      "auctionDateFrom",
      "auctionDateTo",
      "bankName",
      "city",
      "platform",
      "status",
      "sort",
      "desk",
    ],
  },
};

/** True when this list page owns the top-bar search. */
export function hasListingTopSearch(pathname: string) {
  return pathname in CONFIGS;
}

/** Page-specific GET search for review, properties, and auctions lists. */
export function ListingTopSearch() {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const q = searchParams.get("q") ?? "";
  const [value, setValue] = useState(q);

  useEffect(() => {
    setValue(q);
  }, [q]);

  const config = CONFIGS[pathname];
  if (!config) {
    return null;
  }

  const handleClear = () => {
    setValue("");
    const nextParams = new URLSearchParams();
    for (const name of config.preserve) {
      const v = searchParams.get(name);
      if (v) nextParams.set(name, v);
    }
    const query = nextParams.toString();
    router.push(query ? `${config.action}?${query}` : config.action);
  };

  return (
    <form
      action={config.action}
      method="get"
      className="relative hidden md:block md:w-80 shrink-0"
    >
      {config.preserve.map((name) => {
        const value = searchParams.get(name);
        return value ? (
          <input key={name} type="hidden" name={name} value={value} />
        ) : null;
      })}
      <span className="sr-only">{config.placeholder}</span>
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-400"
      />
      <input
        key={`${pathname}:${q}`}
        name="q"
        type="search"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={config.placeholder}
        className="h-9 w-full rounded-lg border border-ink-200 bg-white pr-8 pl-9 text-sm text-ink-800 placeholder:text-ink-400 outline-none transition-colors focus:border-brand focus:ring-1 focus:ring-brand [&::-webkit-search-cancel-button]:hidden"
      />
      {value ? (
        <button
          type="button"
          onClick={handleClear}
          aria-label="Clear search"
          className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-0.5 text-ink-400 hover:text-ink-700 focus:outline-none"
        >
          <X className="size-4" />
        </button>
      ) : null}
    </form>
  );
}
