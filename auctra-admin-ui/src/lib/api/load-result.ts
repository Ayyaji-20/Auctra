import { isApiError } from "@/lib/api/errors";
import { friendlyError } from "@/lib/ui/friendly-notice";

export type LoadResult<T> =
  | { ok: true; data: T }
  | { ok: false; message: string; requestId: string | null; notFound: boolean };

/** Runs a resource loader and converts thrown errors into a renderable result. */
export async function loadResult<T>(
  loader: () => Promise<T>,
  fallbackMessage: string
): Promise<LoadResult<T>> {
  try {
    return { ok: true, data: await loader() };
  } catch (error) {
    return {
      ok: false,
      message: friendlyError(error, fallbackMessage),
      requestId: isApiError(error) ? error.requestId : null,
      notFound: isApiError(error) && error.status === 404,
    };
  }
}
