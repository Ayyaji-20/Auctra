/** Typed error thrown by the shared API client. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;
  readonly requestId: string | null;

  constructor(input: {
    message: string;
    status: number;
    code: string;
    retryable: boolean;
    requestId?: string | null;
  }) {
    super(input.message);
    this.name = "ApiError";
    this.status = input.status;
    this.code = input.code;
    this.retryable = input.retryable;
    this.requestId = input.requestId ?? null;
  }
}

/** True when an unknown throw is an ApiError. */
export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

/** The access token was missing or rejected. */
export function isAuthFailure(error: unknown): boolean {
  return (
    isApiError(error) &&
    (error.status === 401 || error.code === "AUTHENTICATION_REQUIRED")
  );
}
