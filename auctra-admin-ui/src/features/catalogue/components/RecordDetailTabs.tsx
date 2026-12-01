"use client";

import { cn } from "cn";

export type RecordDetailTab<T extends string> = {
  id: T;
  label: string;
  count?: number;
  countBadge?: boolean;
};

export function RecordDetailTabs<T extends string>({
  active,
  onChange,
  tabs,
}: {
  active: T;
  onChange: (tab: T) => void;
  tabs: RecordDetailTab<T>[];
}) {
  return (
    <nav
      aria-label="Record details"
      className="-mx-3 overflow-x-auto border-b border-ink-200 px-3 pb-1 sm:-mx-4 sm:px-4 md:-mx-6 md:px-6"
    >
      <div className="flex gap-5 text-sm sm:gap-6">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => onChange(tab.id)}
            aria-current={active === tab.id ? "page" : undefined}
            className={cn(
              "-mb-px shrink-0 border-b-2 pb-3 font-medium transition-colors",
              active === tab.id
                ? "border-brand text-brand"
                : "border-transparent text-ink-500 hover:text-ink-700",
            )}
          >
            {tab.label}
            {tab.count != null && tab.count > 0 ? (
              tab.countBadge ? (
                <ActivityCountBadge count={tab.count} />
              ) : (
                ` (${tab.count})`
              )
            ) : null}
          </button>
        ))}
      </div>
    </nav>
  );
}

export function ActivityCountBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span
      aria-label={`${count} activity items`}
      className="ml-1.5 inline-flex min-w-5 items-center justify-center rounded-full bg-ink-100 px-1.5 py-0.5 text-[11px] font-semibold leading-none text-ink-700"
    >
      {count}
    </span>
  );
}
