import { BrandBanner } from "@/components/brand/BrandBanner";
import { BrandPanel } from "@/components/brand/BrandPanel";
import { SignInForm } from "@/features/session/components/SignInForm";

/** Split/stacked sign-in chrome that matches the desktop and mobile comps. */
export function SignInLayout({ returnTo }: { returnTo: string }) {
  return (
    <div className="grid min-h-screen min-h-[100dvh] bg-background lg:grid-cols-2">
      <BrandPanel />
      <BrandBanner />
      <section className="relative flex min-h-0 flex-1 flex-col px-6 py-10 sm:px-10 lg:px-16 lg:py-0">
        <div className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center">
          <SignInForm returnTo={returnTo} />
        </div>
        <p className="mt-10 text-center text-xs text-muted-foreground lg:mt-0 lg:mb-8">
          <span className="hidden lg:inline">
            Auctra internal console · Authorised staff only
          </span>
          <span className="lg:hidden">Authorised staff only</span>
        </p>
      </section>
    </div>
  );
}
