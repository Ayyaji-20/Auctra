import { AuctraLogo } from "@/components/brand/AuctraLogo";
import { BrandSkyline } from "@/components/brand/BrandSkyline";

/** Full-height teal panel for desktop sign-in. */
export function BrandPanel() {
  return (
    <aside className="relative hidden min-h-full overflow-hidden bg-brand text-brand-foreground lg:flex lg:flex-col">
      <div className="absolute inset-0 text-brand-muted">
        <BrandSkyline className="absolute inset-x-0 bottom-0 h-[78%] w-full" />
      </div>
      <div className="relative px-12 pt-12">
        <AuctraLogo />
      </div>
      <div className="relative mt-auto px-12 pb-14">
        <p className="text-xs font-medium tracking-[0.28em] text-brand-muted">
          ADMIN CONSOLE
        </p>
        <h1 className="mt-4 max-w-md text-4xl font-semibold tracking-tight text-brand-foreground">
          Bank auction listings, review and leads — in one place.
        </h1>
        <p className="mt-4 max-w-md text-sm leading-6 text-brand-muted">
          Access is by invitation from an Auctra administrator.
        </p>
      </div>
    </aside>
  );
}
