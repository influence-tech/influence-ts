import {
  APIConnectionError,
  APIError,
  APITimeoutError,
  InfluenceError,
  RateLimitError,
  makeAPIError,
  parseRetryAfter,
} from "./errors.js";
import type { ApiKeyScope } from "./types.js";
import { VERSION } from "./version.js";

/** Sent on every request. */
export const USER_AGENT = `influence-ts/${VERSION}`;

/** A Retry-After longer than this is not slept through: the error goes to the caller instead. */
export const MAX_RETRY_AFTER_SECONDS = 60;

export interface TransportConfig {
  apiKey: string;
  baseURL: string;
  timeout: number;
  maxRetries: number;
  retryBaseDelay: number;
  retryMaxDelay: number;
  headers: Record<string, string>;
  fetch: typeof fetch | undefined;
}

export interface TransportRequest {
  method: "GET" | "POST";
  /** Path under the base URL (`/v1/jobs`), or the absolute URL to fetch when `download` is set. */
  path: string;
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  headers?: Record<string, string>;
  /** Send the API key; true unless the endpoint is public. */
  auth?: boolean;
  /** Fetch an absolute signed URL and return its bytes, sending neither the key nor the custom headers. */
  download?: boolean;
  /** Scope the operation needs, reported by PermissionDeniedError when the API does not name it. */
  scope?: ApiKeyScope;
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

/** Resolves after `ms`, or rejects with the signal's reason as soon as it aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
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
  /** Exponential backoff with jitter: base * 2^retry, capped at the maximum, minus up to 25% at random. */
  function backoff(retry: number): number {
    return Math.min(config.retryMaxDelay, config.retryBaseDelay * 2 ** retry) * (1 - Math.random() * 0.25);
  }

  /** Milliseconds to wait before retrying after `error`, or undefined when it must not be retried. */
  function retryDelay(error: unknown, retry: number): number | undefined {
    if (error instanceof APIConnectionError || error instanceof APITimeoutError) return backoff(retry);
    if (!(error instanceof APIError) || !isRetryableStatus(error.status)) return undefined;
    const retryAfter =
      error instanceof RateLimitError ? error.retryAfter : parseRetryAfter(error.headers.get("retry-after"));
    if (retryAfter === undefined) return backoff(retry);
    return retryAfter <= MAX_RETRY_AFTER_SECONDS ? retryAfter * 1000 : undefined;
  }

  function buildURL(req: TransportRequest): string {
    if (req.download) return req.path;
    const url = new URL(config.baseURL + req.path);
    for (const [name, value] of Object.entries(req.query ?? {})) {
      if (value !== undefined) url.searchParams.set(name, String(value));
    }
    return url.toString();
  }

  function buildHeaders(req: TransportRequest): Headers {
    if (req.download) return new Headers({ "User-Agent": USER_AGENT });
    const headers = new Headers(config.headers);
    for (const [name, value] of Object.entries(req.headers ?? {})) headers.set(name, value);
    headers.set("Accept", "application/json");
    headers.set("User-Agent", USER_AGENT);
    if (req.body !== undefined) headers.set("Content-Type", "application/json");
    if (req.auth === false) headers.delete("Authorization");
    else headers.set("Authorization", `Bearer ${config.apiKey}`);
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
      if (signal?.aborted) return signal.reason;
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
      if (response.ok && req.download) {
        let bytes: ArrayBuffer;
        try {
          bytes = await response.arrayBuffer();
        } catch (error) {
          throw failure(error);
        }
        return { data: bytes as T, status: response.status, headers: response.headers };
      }
      let text: string;
      try {
        text = await response.text();
      } catch (error) {
        throw failure(error);
      }
      if (!response.ok) {
        throw makeAPIError(response.status, parseErrorPayload(text), response.headers, req.scope);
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
    for (let retry = 0; ; retry++) {
      if (req.signal?.aborted) throw req.signal.reason;
      try {
        return await attempt<T>(url, init, req);
      } catch (error) {
        const delay = retry < config.maxRetries ? retryDelay(error, retry) : undefined;
        if (delay === undefined) throw error;
        await sleep(delay, req.signal);
      }
    }
  }

  return { request };
}
