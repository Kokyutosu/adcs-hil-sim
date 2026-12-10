/** Body shape of an error response returned by the backend. */
interface ErrorBody {
  error?: string;
  message?: string;
}

/** Error raised when the backend answers with a non-successful HTTP status. */
export class ApiError extends Error {
  /** HTTP status code returned by the backend. */
  readonly status: number;

  /** Creates an API error with the status code and the message from the server. */
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

/** Reads the server error message from a failed response, with a generic fallback. */
const readErrorMessage = async (response: Response): Promise<string> => {
  try {
    const body = (await response.json()) as ErrorBody;
    if (body.message) {
      return body.message;
    }
    if (body.error) {
      return body.error;
    }
  } catch {
    // The response body was empty or not JSON; use the status fallback below.
  }
  return `Request failed with status ${response.status}`;
};

/** Sends a GET request to the backend and returns the parsed JSON body. */
export async function apiGet<T>(path: string): Promise<T> {
  const response = await fetch(path);
  if (!response.ok) {
    throw new ApiError(response.status, await readErrorMessage(response));
  }
  return (await response.json()) as T;
}

/** Sends a POST request with an optional JSON body and returns the parsed JSON body. */
export async function apiPost<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method: 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    throw new ApiError(response.status, await readErrorMessage(response));
  }
  return (await response.json()) as T;
}

/** Builds a WebSocket URL for a path on the host that serves the page. */
export const buildWebSocketUrl = (path: string): string => {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}${path}`;
};
