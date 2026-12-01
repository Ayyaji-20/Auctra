import Link from "next/link";
import { ChevronLeft } from "lucide-react";

type CatalogueBackNavProps = {
  href: string;
  label: string;
  current: string;
};

/** Breadcrumb with back link — matches Review queue header pattern. */
export function CatalogueBackNav({
  href,
  label,
  current,
}: CatalogueBackNavProps) {
  return (
    <nav className="flex min-w-0 items-center gap-1 sm:gap-1.5 text-sm">
      <Link
        href={href}
        className="inline-flex shrink-0 items-center gap-0.5 font-medium text-ink-800 hover:underline"
      >
        <ChevronLeft className="size-4 text-ink-500" />
        {label}
      </Link>
      <span className="hidden sm:inline text-ink-400" aria-hidden>
        /
      </span>
      <span className="hidden sm:inline truncate font-semibold text-ink-800">{current}</span>
    </nav>
  );
}
