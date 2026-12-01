import { notFound } from "next/navigation";
import { ErrorState } from "@/components/shared/ErrorState";

type Failure = { message: string; requestId?: string | null; notFound?: boolean };

/**
 * What a page returns when its data didn't load. Call it from the page
 * itself (not as a child) so a 404 still becomes the not-found page.
 */
export function failedPage(
  failure: Failure,
  { notFoundOn404 = false }: { notFoundOn404?: boolean } = {},
) {
  if (notFoundOn404 && failure.notFound) notFound();
  return (
    <div className="py-6">
      <ErrorState message={failure.message} requestId={failure.requestId} />
    </div>
  );
}
