import { API_KEY_SCOPES, type ApiKeyScope, type Job } from "./types.js";

/** Base class of every error this library throws. */
export class InfluenceError extends Error {
  override name = "InfluenceError";
}

/** Fields of an {@link APIError}. */
export interface APIErrorInit {
  status: number;
  code: string;
  message: string;
  requestId: string | undefined;
  details: Record<string, unknown>;
  headers: Headers;
}

/** The API answered with a non-2xx status. */
export class APIError extends InfluenceError {
  override name = "APIError";
  /** HTTP status of the answer. */
  readonly status: number;
  /** Stable machine code of the error, such as `insufficient_credits`; `http_<status>` when the body has none. */
  readonly code: string;
  /** Id of the request, to quote when contacting support. */
  readonly requestId: string | undefined;
  /** Extra fields of the error body besides code and message (issues, retryAfterSeconds, details...). */
  readonly details: Record<string, unknown>;
  /** Headers of the answer. */
  readonly headers: Headers;

  constructor(init: APIErrorInit) {
    super(init.message);
    this.status = init.status;
    this.code = init.code;
    this.requestId = init.requestId;
    this.details = init.details;
    this.headers = init.headers;
  }
}

/** 400: the request is invalid (validation_failed, api_key_in_query...). */
export class BadRequestError extends APIError {
  override name = "BadRequestError";
}

/** 401: the API key is missing, unknown or revoked. */
export class AuthenticationError extends APIError {
  override name = "AuthenticationError";
}

/** 402: the org's balance does not cover the job. */
export class InsufficientCreditsError extends APIError {
  override name = "InsufficientCreditsError";
}

/** 403: the key lacks a scope, its creator's org role forbids the call, or the org is restricted. */
export class PermissionDeniedError extends APIError {
  override name = "PermissionDeniedError";
  /** For `insufficient_scope`: the scope the call needs. */
  readonly missingScope: ApiKeyScope | undefined;

  constructor(init: APIErrorInit, missingScope: ApiKeyScope | undefined) {
    super(init);
    this.missingScope = missingScope;
  }
}

/** 404: no such job, asset or model in the org. */
export class NotFoundError extends APIError {
  override name = "NotFoundError";
}

/** 409: the request conflicts with the org's state (job_webhook_secret_required...). */
export class ConflictError extends APIError {
  override name = "ConflictError";
}

/** 422: blocked by moderation, wrong mode, invalid input or forbidden webhook target. */
export class UnprocessableEntityError extends APIError {
  override name = "UnprocessableEntityError";
}

/** 429: the key's per-minute rate limit is reached. */
export class RateLimitError extends APIError {
  override name = "RateLimitError";
  /** Seconds to wait before the next call, from the Retry-After header. */
  readonly retryAfter: number | undefined;

  constructor(init: APIErrorInit, retryAfter: number | undefined) {
    super(init);
    this.retryAfter = retryAfter;
  }
}

/** 5xx: the API failed; such calls are retried automatically. */
export class InternalServerError extends APIError {
  override name = "InternalServerError";
}

/** The request never got an answer: DNS, TCP, TLS or a reset connection. */
export class APIConnectionError extends InfluenceError {
  override name = "APIConnectionError";
}

/**
 * A request exceeded the client `timeout`, or `jobs.wait()`, `subscribe()` or
 * `assets.download({ waitForUrl })` exceeded its time budget.
 */
export class APITimeoutError extends InfluenceError {
  override name = "APITimeoutError";
  /** For a wait that timed out: the last state of the job. */
  readonly job: Job | undefined;

  constructor(message: string, options: { cause?: unknown; job?: Job } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.job = options.job;
  }
}

/** `subscribe()` saw the job end as failed, canceled or expired. */
export class JobFailedError extends InfluenceError {
  override name = "JobFailedError";
  /** The job in its final state. */
  readonly job: Job;
  /** The job's error code, or its status (`canceled`, `expired`) when it carries none. */
  readonly code: string;
  /** True when the same request may succeed if sent again. */
  readonly retryable: boolean;

  constructor(job: Job) {
    const code = job.error?.code ?? job.status;
    super(`Job ${job.id} ended as ${job.status}${code === job.status ? "" : ` (${code})`}`);
    this.job = job;
    this.code = code;
    this.retryable = job.error?.retryable ?? false;
  }
}

/** Parses a Retry-After value (delta seconds or HTTP date) into seconds. */
export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
  if (value === null) return undefined;
  const trimmed = value.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, Math.ceil((date - now) / 1000));
}

interface ParsedErrorBody {
  code: string | undefined;
  message: string | undefined;
  requestId: string | undefined;
  details: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readErrorBody(body: unknown): ParsedErrorBody {
  if (!isRecord(body) || !isRecord(body.error)) {
    const text = typeof body === "string" && body.trim() !== "" ? body.trim().slice(0, 200) : undefined;
    return { code: undefined, message: text, requestId: undefined, details: {} };
  }
  const { code, message, ...details } = body.error;
  return {
    code: typeof code === "string" ? code : undefined,
    message: typeof message === "string" ? message : undefined,
    requestId: typeof body.requestId === "string" ? body.requestId : undefined,
    details,
  };
}

function isScope(value: unknown): value is ApiKeyScope {
  return typeof value === "string" && (API_KEY_SCOPES as readonly string[]).includes(value);
}

function hintFor(status: number, code: string, extra: { scope?: ApiKeyScope; retryAfter?: number }): string | undefined {
  switch (code) {
    case "api_key_in_query":
      return "Send the key in the Authorization header only, never in the URL.";
    case "api_key_required":
      return "Pass apiKey to createInfluenceClient() or set INFLUENCE_API_KEY.";
    case "api_key_invalid":
      return "The key is unknown or revoked; create a new key in the dashboard.";
    case "insufficient_credits":
      return "Top up the org's credit balance (1 credit = 0.01 USD) and retry.";
    case "insufficient_scope":
      return extra.scope
        ? `The key lacks the "${extra.scope}" scope; use a key that has it.`
        : "The key lacks the scope this call needs.";
    case "forbidden":
      return "The org role of the member who created the key does not allow this call.";
    case "job_webhook_secret_required":
      return "This job sets a webhook, and job notifications are signed with the org's job webhook secret, which does not exist yet. Create the org's job webhook secret first (dashboard, webhook settings), then retry; or drop `webhook` and poll with jobs.wait().";
    case "prompt_blocked":
      return "Moderation blocked this input; change the prompt or the media and retry.";
    case "webhook_target_forbidden":
      return "The webhook URL points to a private or loopback address; use a public HTTPS endpoint.";
    default:
      break;
  }
  if (status === 403 && code.startsWith("org_")) {
    return `The org is ${code.slice(4).replace(/_/g, " ")}, so the API refuses its calls until it is restored.`;
  }
  if (status === 422) {
    return "Check `mode` and `input` against the model's inputSchema from models.list(); details.issues lists the problems when the API sends them.";
  }
  if (status === 429 && extra.retryAfter !== undefined) {
    return `Retry after ${extra.retryAfter} s.`;
  }
  return undefined;
}

function formatMessage(status: number, code: string, serverMessage: string | undefined, hint: string | undefined): string {
  const base = `${status} ${code}: ${(serverMessage ?? `HTTP ${status}`).trim()}`;
  if (hint === undefined) return base;
  return `${base}${/[.!?]$/.test(base) ? " " : ". "}${hint}`;
}

/** Builds the error class matching an HTTP status and an error body. */
export function makeAPIError(status: number, body: unknown, headers: Headers, scope?: ApiKeyScope): APIError {
  const parsed = readErrorBody(body);
  const code = parsed.code ?? `http_${status}`;
  const missingScope =
    status === 403 && code === "insufficient_scope"
      ? [parsed.details.missingScope, parsed.details.scope, parsed.details.requiredScope].find(isScope) ?? scope
      : undefined;
  const bodyRetryAfter = parsed.details.retryAfterSeconds;
  const retryAfter =
    status === 429
      ? parseRetryAfter(headers.get("retry-after")) ?? (typeof bodyRetryAfter === "number" ? bodyRetryAfter : undefined)
      : undefined;
  const hint = hintFor(status, code, {
    ...(missingScope === undefined ? {} : { scope: missingScope }),
    ...(retryAfter === undefined ? {} : { retryAfter }),
  });
  const init: APIErrorInit = {
    status,
    code,
    message: formatMessage(status, code, parsed.message, hint),
    requestId: parsed.requestId,
    details: parsed.details,
    headers,
  };
  if (status === 400) return new BadRequestError(init);
  if (status === 401) return new AuthenticationError(init);
  if (status === 402) return new InsufficientCreditsError(init);
  if (status === 403) return new PermissionDeniedError(init, missingScope);
  if (status === 404) return new NotFoundError(init);
  if (status === 409) return new ConflictError(init);
  if (status === 422) return new UnprocessableEntityError(init);
  if (status === 429) return new RateLimitError(init, retryAfter);
  if (status >= 500) return new InternalServerError(init);
  return new APIError(init);
}
