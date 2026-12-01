/**
 * Shapes of the Influence REST API v1 (https://api.influence.tech/v1).
 * They mirror the server's contract one to one: ids are UUID strings, dates are ISO 8601 strings
 * and credits are integers (1 credit = 0.01 USD).
 */

/** Scopes an org API key can carry. A key never exceeds the org role of the member who created it. */
export const API_KEY_SCOPES = [
  "jobs:read",
  "jobs:write",
  "models:read",
  "assets:read",
  "account:read",
] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

/** Every status a job can have, in lifecycle order. */
export const JOB_STATUSES = [
  "queued",
  "submitted",
  "processing",
  "completed",
  "failed",
  "canceled",
  "expired",
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/** Statuses after which a job never changes again. */
export const TERMINAL_JOB_STATUSES = ["completed", "failed", "canceled", "expired"] as const;
export type TerminalJobStatus = (typeof TERMINAL_JOB_STATUSES)[number];

/** True when the job reached a final status (completed, failed, canceled or expired). */
export function isTerminalStatus(status: JobStatus): status is TerminalJobStatus {
  return (TERMINAL_JOB_STATUSES as readonly string[]).includes(status);
}

/** Format the API accepts for the `Idempotency-Key` header of POST /v1/jobs. */
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_.:-]{8,128}$/;

/** Body of POST /v1/jobs. */
export interface CreateJobRequest {
  /** A model id from `models.list()`. */
  model: string;
  /** The model's operation as `models.list()` reports it (t2i, t2v, i2v, tts...). */
  mode: string;
  /** The model's input, following its `inputSchema`. Media inputs are asset ids. */
  input: Record<string, unknown>;
  /** HTTPS URL that receives this job's signed events (http is accepted outside production). */
  webhook?: string;
}

/** One output of a job. */
export interface JobOutput {
  assetId: string;
  kind: string;
}

/** Why a job did not complete. */
export interface JobError {
  code: string;
  retryable: boolean;
}

/** A generation job. */
export interface Job {
  id: string;
  object: "job";
  status: JobStatus;
  /** Id of the model that runs the job. */
  model: string;
  mode: string;
  /** Credits held at creation, charged on completion, released on failure or cancel. */
  credits: number;
  outputs: JobOutput[];
  error: JobError | null;
  webhook: string | null;
  createdAt: string;
  completedAt: string | null;
}

/** A page of jobs, newest first. */
export interface JobList {
  object: "list";
  data: Job[];
  /** Pass it as `cursor` to get the next page; null on the last page. */
  nextCursor: string | null;
}

/** Query of GET /v1/jobs. */
export interface ListJobsParams {
  /** Page size, 1 to 100. */
  limit?: number;
  cursor?: string;
  status?: JobStatus;
}

/** A model of the enabled catalogue. */
export interface Model {
  id: string;
  object: "model";
  name: string;
  mode: string;
  outputKind: string;
  /** JSON Schema of the model's `input`. */
  inputSchema: Record<string, unknown>;
  /** Price in credits at the input schema defaults, or null when it depends on the input. */
  credits: number | null;
  /** True when the org's plan does not include this model. */
  locked: boolean;
  degraded: boolean;
}

/** The enabled catalogue. */
export interface ModelList {
  object: "list";
  data: Model[];
}

/** A stored output (or upload) of the org. */
export interface Asset {
  id: string;
  object: "asset";
  kind: string;
  status: string;
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  aiLabel: boolean;
  jobId: string | null;
  createdAt: string;
  /** Short-lived signed download URL; null until the asset is ready. */
  url: string | null;
}

/** The calling key, its org and the credit balance. */
export interface Me {
  object: "me";
  org: { id: string };
  key: {
    id: string;
    name: string;
    display: string;
    scopes: ApiKeyScope[];
    rateLimitPerMinute: number;
  };
  balance: {
    /** Credits available to spend. */
    available: number;
    /** Credits held by running jobs. */
    held: number;
    debt: number;
  };
}

/** Body of every error answer. `code` is the stable, machine-readable part. */
export interface ErrorBody {
  error: { code: string; message: string; [field: string]: unknown };
  requestId?: string;
  [field: string]: unknown;
}

/** The OpenAPI 3.1 document of REST v1, as GET /v1/openapi.json serves it. */
export interface OpenAPIDocument {
  openapi: string;
  info: { title: string; version: string; [field: string]: unknown };
  paths: Record<string, unknown>;
  [field: string]: unknown;
}
