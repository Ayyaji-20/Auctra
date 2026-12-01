"use client";

import { useState, useTransition, type ReactNode } from "react";
import { Search, SlidersHorizontal, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { cn } from "cn";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { CatalogFilterSelect } from "@/components/shared/CatalogFilterSelect";

type HiddenValues = Record<string, string | undefined>;

/** Carries the current list filters through a GET form; empty and "all" values are dropped. */
export function HiddenFields({ values }: { values: HiddenValues }) {
  return (
    <>
      {Object.entries(values).map(([name, value]) =>
        value && value !== "all" ? (
          <input key={name} type="hidden" name={name} value={value} />
        ) : null,
      )}
    </>
  );
}

export function filterOptions(
  values: string[],
  selected: string,
  allLabel: string,
) {
  const unique = [...new Set(values.filter(Boolean))];
  if (selected && !unique.includes(selected)) unique.unshift(selected);
  return [
    { value: "", label: allLabel },
    ...unique.map((value) => ({ value, label: value })),
  ];
}

export function FilterField({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <label className="block space-y-2 text-base font-medium text-ink-700">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function MobileSearchForm({
  action,
  hidden,
  query,
  placeholder,
  clearHref,
}: {
  action: string;
  hidden: HiddenValues;
  query: string;
  placeholder: string;
  clearHref: string;
}) {
  const router = useRouter();
  const [searchValue, setSearchValue] = useState(query);
  const [seenQuery, setSeenQuery] = useState(query);
  if (seenQuery !== query) {
    setSeenQuery(query);
    setSearchValue(query);
  }

  return (
    <form action={action} method="get" className="relative min-w-0 flex-1">
      <HiddenFields values={hidden} />
      <Search className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-ink-500" />
      <input
        name="q"
        type="search"
        value={searchValue}
        onChange={(e) => setSearchValue(e.target.value)}
        placeholder={placeholder}
        className="h-13 w-full rounded-2xl border border-ink-200 bg-ink-50 pr-10 pl-11 text-base text-ink-800 outline-none placeholder:text-ink-400 focus:border-brand [&::-webkit-search-cancel-button]:hidden"
      />
      {searchValue ? (
        <button
          type="button"
          onClick={() => {
            setSearchValue("");
            router.push(clearHref);
          }}
          aria-label="Clear search"
          className="absolute top-1/2 right-3 -translate-y-1/2 rounded-full p-1 text-ink-500 hover:text-ink-800 focus:outline-none"
        >
          <X className="size-5" />
        </button>
      ) : null}
    </form>
  );
}

/**
 * Bottom sheet of list filters. Each change asks `count` for a live
 * "Show N" preview; submitting navigates with the form's GET params.
 */
export function FilterSheet<T>({
  triggerLabel,
  action,
  hidden,
  total,
  count,
  submitLabel,
  maxHeightClassName = "max-h-[90dvh]",
  footerClassName,
  cancelClassName,
  submitClassName,
  children,
}: {
  triggerLabel: string;
  action: string;
  hidden: HiddenValues;
  total: T;
  count: (formData: FormData) => Promise<T>;
  submitLabel: (total: T) => string;
  maxHeightClassName?: string;
  footerClassName: string;
  cancelClassName: string;
  submitClassName: string;
  children: (preview: () => void) => ReactNode;
}) {
  const [localTotal, setLocalTotal] = useState(total);
  const [seenTotal, setSeenTotal] = useState(total);
  if (seenTotal !== total) {
    setSeenTotal(total);
    setLocalTotal(total);
  }
  const [isPending, startTransition] = useTransition();
  const [form, setForm] = useState<HTMLFormElement | null>(null);

  function preview() {
    if (!form) return;
    const formData = new FormData(form);
    startTransition(async () => {
      try {
        setLocalTotal(await count(formData));
      } catch {
        // The preview is best effort; the submitted page shows the real total.
      }
    });
  }

  return (
    <Sheet>
      <SheetTrigger asChild>
        <button
          type="button"
          aria-label={triggerLabel}
          className="flex size-13 shrink-0 items-center justify-center rounded-2xl border border-ink-200 bg-white text-brand"
        >
          <SlidersHorizontal className="size-5" />
        </button>
      </SheetTrigger>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        className={cn(
          "inset-x-0 bottom-0 w-full rounded-t-[2rem] border-0 bg-white px-6 pt-3 pb-6 sm:mx-auto sm:max-w-lg isolate",
          maxHeightClassName,
        )}
      >
        <div
          id="catalog-mobile-portal-root"
          className="absolute inset-0 pointer-events-none z-[100] [&>*]:pointer-events-auto"
        />
        <div className="mx-auto h-1 w-14 rounded-full bg-sheet-handle" />
        <div className="flex items-center justify-between pt-3">
          <SheetTitle className="text-[1.75rem] font-semibold text-brand">
            Filters
          </SheetTitle>
          <Link
            href={action}
            className="font-medium text-brand underline underline-offset-4"
          >
            Reset all
          </Link>
        </div>
        <form
          ref={setForm}
          action={action}
          method="get"
          className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto py-2"
        >
          <HiddenFields values={hidden} />
          {children(preview)}
          <div className={footerClassName}>
            <SheetClose asChild>
              <button type="button" className={cancelClassName}>
                Cancel
              </button>
            </SheetClose>
            <button
              type="submit"
              disabled={isPending}
              className={submitClassName}
            >
              {submitLabel(localTotal)}
            </button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}

export function MobileSortForm({
  action,
  hidden,
  id,
  label,
  value,
  options,
  className,
  selectClassName,
  labelClassName,
}: {
  action: string;
  hidden: HiddenValues;
  id: string;
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  className: string;
  selectClassName: string;
  labelClassName: string;
}) {
  return (
    <form action={action} method="get" className={className}>
      <HiddenFields values={hidden} />
      <span className={labelClassName}>Sort:</span>
      <CatalogFilterSelect
        id={id}
        name="sort"
        label={label}
        value={value}
        options={options}
        className={selectClassName}
      />
    </form>
  );
}
