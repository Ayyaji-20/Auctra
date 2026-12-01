import { AuctraLogo } from "@/components/brand/AuctraLogo";
import { BrandSkyline } from "@/components/brand/BrandSkyline";

/** Compact teal header for mobile sign-in. */
export function BrandBanner() {
  return (
    <header className="relative overflow-hidden bg-brand px-6 py-10 text-brand-foreground lg:hidden">
      <div className="absolute inset-0 text-brand-muted">
        <BrandSkyline className="absolute inset-x-0 bottom-0 h-full w-full opacity-80" />
      </div>
      <div className="relative">
        <AuctraLogo />
        <p className="mt-4 text-xs font-medium tracking-[0.28em] text-brand-muted">
          ADMIN CONSOLE
        </p>
      </div>
    </header>
  );
}
