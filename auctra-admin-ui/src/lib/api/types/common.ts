import type { CatalogueListFacets } from "@/lib/api/types/catalogue";

export type Paginated<T> = {
  items: T[];
  nextCursor: string | null;
  total?: number;
  /** The search stopped counting at 10,000; `total` is a lower bound. */
  totalCapped?: boolean;
  limit?: number;
  facets?: CatalogueListFacets;
};

export type ApiSuccess<T> = {
  success: true;
  data: T;
  meta: {
    requestId: string;
    nextCursor?: string | null;
    limit?: number;
  };
};

export type ApiErrorBody = {
  success: false;
  error: {
    code: string;
    message: string;
    retryable: boolean;
    details: Array<{ path?: string; message?: string }>;
  };
  meta: {
    requestId: string;
  };
};
