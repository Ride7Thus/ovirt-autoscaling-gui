// Errors of the backend (FastAPI): {"detail": "<message>"}, or for a request
// outside the schema (422) {"detail": [{loc, msg, type}, ...]}. The BFF
// answers its own errors in the same shape.

export const HTTP_TITLES: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  409: 'Conflict',
  422: 'Unprocessable Content',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
};

export class ApiError extends Error {
  readonly status: number;
  readonly title: string;
  readonly operation?: string;

  constructor(status: number, message: string, operation?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.title = HTTP_TITLES[status] ?? '';
    this.operation = operation;
  }

  /** Builds an ApiError from an error body of the backend or the BFF. */
  static fromBody(status: number, body: unknown, operation?: string): ApiError {
    const detail = (body as { detail?: unknown } | null)?.detail;
    if (typeof detail === 'string' && detail) return new ApiError(status, detail, operation);
    if (Array.isArray(detail) && detail.length) return new ApiError(status, detail.map(problemText).join('; '), operation);
    const text = typeof body === 'string' && body ? body : `HTTP ${status}`;
    return new ApiError(status, text, operation);
  }
}

/** "max_size: Input should be greater than or equal to 0" (the location without "body"). */
function problemText(p: unknown): string {
  const { loc, msg } = (p ?? {}) as { loc?: unknown[]; msg?: string };
  const where = (loc ?? []).filter((x) => x !== 'body' && x !== 'query' && x !== 'path').join('.');
  return where ? `${where}: ${msg ?? ''}` : (msg ?? '');
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error) return e.message;
  return String(e);
}
