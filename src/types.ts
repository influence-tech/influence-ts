/**
 * Shapes of the Influence REST API v1 (https://api.influence.tech/v1).
 * They mirror the server's contract one to one: ids are UUID strings, dates are ISO 8601 strings
 * and credits are integers (1 credit = 0.01 USD).
 */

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

/** Body of POST /v1/jobs. */
export interface CreateJobRequest {
  /** A model id. */
  model: string;
  /** The model's operation (t2i, t2v, i2v, tts...). */
  mode: string;
  /** The model's input. Media inputs are asset ids. */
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

/** Body of every error answer. `code` is the stable, machine-readable part. */
export interface ErrorBody {
  error: { code: string; message: string; [field: string]: unknown };
  requestId?: string;
  [field: string]: unknown;
}
