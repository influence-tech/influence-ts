import { APIConnectionError, APITimeoutError, InfluenceError, makeAPIError } from "./errors.js";
import { VERSION } from "./version.js";

/** Sent on every request. */
export const USER_AGENT = `influence-ts/${VERSION}`;

export interface TransportConfig {
  apiKey: string;
  baseURL: string;
  timeout: number;
  headers: Record<string, string>;
  fetch: typeof fetch | undefined;
}

export interface TransportRequest {
  method: "GET" | "POST";
  /** Path under the base URL (`/v1/jobs`). */
  path: string;
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  signal?: AbortSignal | undefined;
}

export interface TransportResponse<T> {
  data: T;
  status: number;
  headers: Headers;
}

export interface Transport {
  request<T>(req: TransportRequest): Promise<TransportResponse<T>>;
}

function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error ? ` (${error.cause.message})` : "";
  return `${error.message}${cause}`;
}

function parseErrorPayload(text: string): unknown {
  if (text.trim() === "") return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

export function createTransport(config: TransportConfig): Transport {
  function buildURL(req: TransportRequest): string {
    const url = new URL(config.baseURL + req.path);
    for (const [name, value] of Object.entries(req.query ?? {})) {
      if (value !== undefined) url.searchParams.set(name, String(value));
    }
    return url.toString();
  }

  function buildHeaders(req: TransportRequest): Headers {
    const headers = new Headers(config.headers);
    headers.set("Accept", "application/json");
    headers.set("User-Agent", USER_AGENT);
    if (req.body !== undefined) headers.set("Content-Type", "application/json");
    headers.set("Authorization", `Bearer ${config.apiKey}`);
    return headers;
  }

  async function attempt<T>(url: string, init: RequestInit, req: TransportRequest): Promise<TransportResponse<T>> {
    const fetchImpl = config.fetch ?? globalThis.fetch;
    if (typeof fetchImpl !== "function") {
      throw new InfluenceError("No fetch implementation found: use Node.js 18 or later, or pass options.fetch.");
    }
    const { signal } = req;
    const controller = new AbortController();
    let timedOut = false;
    const onAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, config.timeout);
    const failure = (error: unknown): unknown => {
      if (timedOut) return new APITimeoutError(`Request timed out after ${config.timeout} ms`, { cause: error });
      return new APIConnectionError(`Connection error: ${describe(error)}`, { cause: error });
    };
    try {
      let response: Response;
      try {
        response = await fetchImpl(url, { ...init, signal: controller.signal });
      } catch (error) {
        throw failure(error);
      }
      let text: string;
      try {
        text = await response.text();
      } catch (error) {
        throw failure(error);
      }
      if (!response.ok) {
        throw makeAPIError(response.status, parseErrorPayload(text), response.headers);
      }
      let data: T;
      try {
        data = JSON.parse(text) as T;
      } catch (error) {
        throw new InfluenceError(`The API answered ${response.status} with a body that is not JSON`, { cause: error });
      }
      return { data, status: response.status, headers: response.headers };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  async function request<T>(req: TransportRequest): Promise<TransportResponse<T>> {
    const url = buildURL(req);
    const init: RequestInit = { method: req.method, headers: buildHeaders(req) };
    if (req.body !== undefined) init.body = JSON.stringify(req.body);
    return attempt<T>(url, init, req);
  }

  return { request };
}
