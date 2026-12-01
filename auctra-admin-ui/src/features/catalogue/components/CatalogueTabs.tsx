import Link from "next/link";
import { cn } from "cn";

export type CatalogueTabItem = {
  key: string;
  label: string;
  href: string;
  count?: number;
};

type CatalogueTabsProps = {
  tabs: CatalogueTabItem[];
  activeKey: string;
  className?: string;
};

function tabLabel(label: string, count: number | undefined, active: boolean) {
  if (count == null) return label;
  return (
    <span className="flex items-center gap-1.5">
      {label}
      <span 
        className={cn(
          "rounded-full px-2 py-0.5 text-xs font-bold leading-4",
          active ? "bg-white/20 text-white" : "bg-ink-100 text-ink-700"
        )}
      >
        {count}
      </span>
    </span>
  );
}

/** Count tabs used on Properties and Auctions lists. */
export function CatalogueTabs({
  tabs,
  activeKey,
  className,
}: CatalogueTabsProps) {
  return (
    <nav
      className={cn(
        "mb-5 flex gap-3 overflow-x-auto whitespace-nowrap [&::-webkit-scrollbar]:hidden p-1",
        className,
      )}
    >
      {tabs.map((tab) => {
        const active = activeKey === tab.key;
        return (
          <Link
            key={tab.key}
            href={tab.href}
            className={cn(
              "flex h-9 items-center justify-center rounded-full px-4 text-sm font-semibold transition-colors shrink-0",
              active
                ? "bg-brand text-white"
                : "border border-ink-200 bg-white text-ink-700 hover:bg-gray-50",
            )}
          >
            {tabLabel(tab.label, tab.count, active)}
          </Link>
        );
      })}
    </nav>
  );
}
