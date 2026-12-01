import { randomUUID } from "node:crypto";
import { createTransport, sleep, type Transport, type TransportRequest } from "./core.js";
import { APITimeoutError, InfluenceError, JobFailedError } from "./errors.js";
import {
  IDEMPOTENCY_KEY_PATTERN,
  isTerminalStatus,
  type ApiKeyScope,
  type Asset,
  type CreateJobRequest,
  type Job,
  type JobList,
  type ListJobsParams,
  type Me,
  type Model,
  type ModelList,
  type OpenAPIDocument,
} from "./types.js";

/** Options of {@link createInfluenceClient} and {@link config}. */
export interface ClientOptions {
  /** An org API key (`ik_live_...` or `ik_test_...`). Default: the `INFLUENCE_API_KEY` environment variable. */
  apiKey?: string;
  /** API origin. Default `https://api.influence.tech`. */
  baseURL?: string;
  /** Time limit of one HTTP request, in milliseconds. Default 60000. */
  timeout?: number;
  /** Retries after a network error, a timeout, a 408, a 429 or a 5xx. Default 2. */
  maxRetries?: number;
  /** First retry delay in milliseconds, doubled on each retry (with jitter). Default 500. */
  retryBaseDelay?: number;
  /** Upper bound of a computed retry delay, in milliseconds. Default 8000. */
  retryMaxDelay?: number;
  /** Delay between two polls of `jobs.wait()`, `subscribe()` and `assets.download()`, in milliseconds. Default 2000. */
  pollInterval?: number;
  /** Default time budget of a wait, in milliseconds. Default 600000 (10 minutes). */
  maxPollTime?: number;
  /** Extra headers sent with every API request. */
  headers?: Record<string, string>;
  /** A fetch implementation. Default: the global fetch. */
  fetch?: typeof fetch;
  /** Allow running in a browser, which exposes the API key to every visitor. Default false. */
  dangerouslyAllowBrowser?: boolean;
}

/** Per-call options. */
export interface RequestOptions {
  /** Aborts the call, including its retries and waits. */
  signal?: AbortSignal;
}

export interface CreateJobOptions extends RequestOptions {
  /**
   * Makes the call safe to repeat: a second request with the same key returns the first job
   * (`replayed: true`) instead of creating and billing another. Default: a random UUID, reused
   * across the automatic retries of this call.
   */
  idempotencyKey?: string;
}

export interface CreateJobResult {
  job: Job;
  /** True when the API answered 200: an earlier request with the same idempotency key created the job. */
  replayed: boolean;
}

export interface WaitOptions extends RequestOptions {
  /** Delay between two polls, in milliseconds. Default: the client's `pollInterval`. */
  pollInterval?: number;
  /** Time budget in milliseconds, then {@link APITimeoutError}. Default: the client's `maxPollTime`. */
  timeout?: number;
}

/** Filters of `jobs.listAll()`; `cursor` starts after a page already seen instead of at the newest job. */
export type ListAllJobsParams = ListJobsParams & RequestOptions;

export interface SubscribeOptions extends WaitOptions {
  mode: string;
  input: Record<string, unknown>;
  webhook?: string;
  idempotencyKey?: string;
}

export interface FindModelsParams {
  /** Case-insensitive part of the model name. */
  name?: string;
  /** Exact mode, such as `t2i` or `i2v`. */
  mode?: string;
}

export interface DownloadOptions extends RequestOptions {
  /** While the asset has no URL yet, poll it (at `pollInterval`, up to `maxPollTime`) instead of throwing. */
  waitForUrl?: boolean;
}

export interface JobsResource {
  /** POST /v1/jobs: starts a job and holds its credits. */
  create(body: CreateJobRequest, options?: CreateJobOptions): Promise<CreateJobResult>;
  /** GET /v1/jobs/{id}. */
  get(id: string, options?: RequestOptions): Promise<Job>;
  /** POST /v1/jobs/{id}/cancel: a queued job is canceled at once and its credits released. */
  cancel(id: string, options?: RequestOptions): Promise<Job>;
  /** GET /v1/jobs: one page, newest first. */
  list(params?: ListJobsParams, options?: RequestOptions): Promise<JobList>;
  /** Every job, page after page, following `nextCursor`. */
  listAll(params?: ListAllJobsParams): AsyncGenerator<Job, void, undefined>;
  /** Polls a job until it is completed, failed, canceled or expired, and returns it. */
  wait(id: string, options?: WaitOptions): Promise<Job>;
}

export interface ModelsResource {
  /** GET /v1/models: the enabled catalogue with prices. */
  list(options?: RequestOptions): Promise<ModelList>;
  /** The models matching every given criterion (all models when none is given). */
  find(params?: FindModelsParams, options?: RequestOptions): Promise<Model[]>;
}

export interface AssetsResource {
  /** GET /v1/assets/{id}. */
  get(id: string, options?: RequestOptions): Promise<Asset>;
  /** Fetches the asset's signed URL and returns its bytes. */
  download(id: string, options?: DownloadOptions): Promise<ArrayBuffer>;
}

export interface InfluenceClient {
  readonly jobs: JobsResource;
  readonly models: ModelsResource;
  readonly assets: AssetsResource;
  /** Creates a job, waits for it, and returns it completed; throws {@link JobFailedError} otherwise. */
  subscribe(model: string, options: SubscribeOptions): Promise<Job>;
  /** GET /v1/me: the calling key, its org and the credit balance. */
  me(options?: RequestOptions): Promise<Me>;
  /** GET /v1/openapi.json: the OpenAPI 3.1 document of REST v1, fetched without the key. */
  openapi(options?: RequestOptions): Promise<OpenAPIDocument>;
}

export const DEFAULT_BASE_URL = "https://api.influence.tech";

const DEFAULTS = {
  timeout: 60_000,
  maxRetries: 2,
  retryBaseDelay: 500,
  retryMaxDelay: 8_000,
  pollInterval: 2_000,
  maxPollTime: 600_000,
} as const;

function envApiKey(): string | undefined {
  return typeof process === "undefined" ? undefined : process.env?.INFLUENCE_API_KEY;
}

function isBrowser(): boolean {
  const g = globalThis as Record<string, unknown>;
  return typeof g.window !== "undefined" && typeof g.document !== "undefined";
}

function checkApiKey(apiKey: string | undefined): string {
  if (apiKey === undefined) {
    throw new InfluenceError("Missing API key: pass apiKey to createInfluenceClient() or set INFLUENCE_API_KEY.");
  }
  if (typeof apiKey !== "string" || apiKey.trim() === "") {
    throw new InfluenceError("The API key is empty: pass an org API key (ik_live_... or ik_test_...).");
  }
  if (!/^ik_(live|test)_\S+$/.test(apiKey)) {
    throw new InfluenceError(
      'Invalid API key: an Influence key starts with "ik_live_" or "ik_test_" and has no spaces.',
    );
  }
  return apiKey;
}

function checkBaseURL(baseURL: string): string {
  let url: URL;
  try {
    url = new URL(baseURL);
  } catch {
    throw new InfluenceError(`Invalid baseURL: ${JSON.stringify(baseURL)} is not an absolute URL.`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new InfluenceError(`Invalid baseURL: use an http or https URL, not ${url.protocol}`);
  }
  if (url.search !== "" || url.hash !== "") {
    throw new InfluenceError("Invalid baseURL: it cannot carry a query string or a fragment.");
  }
  // The client adds /v1 itself; accept an origin given with or without it.
  return url.toString().replace(/\/+$/, "").replace(/\/v1$/, "");
}

function checkNumber(name: string, value: number | undefined, fallback: number, min: number, integer = false): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || (integer && !Number.isInteger(value))) {
    throw new InfluenceError(`Invalid ${name}: expected ${integer ? "an integer" : "a number"} >= ${min}, got ${String(value)}.`);
  }
  return value;
}

function pathId(kind: string, id: string): string {
  if (typeof id !== "string" || id.trim() === "" || id === "." || id === "..") {
    throw new InfluenceError(`Invalid ${kind} id: ${JSON.stringify(id)}.`);
  }
  return encodeURIComponent(id);
}

function checkIdempotencyKey(key: string): string {
  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw new InfluenceError(
      "Invalid idempotencyKey: use 8 to 128 characters among letters, digits and _ . : - (a UUID works).",
    );
  }
  return key;
}

/** Creates a client. Several clients with different keys can live side by side. */
export function createInfluenceClient(options: ClientOptions = {}): InfluenceClient {
  if (isBrowser() && options.dangerouslyAllowBrowser !== true) {
    throw new InfluenceError(
      "Refusing to run in a browser: it would expose your API key to every visitor. Call the API from your server, or set dangerouslyAllowBrowser: true if you understand the risk.",
    );
  }
  const apiKey = checkApiKey(options.apiKey ?? envApiKey());
  const pollInterval = checkNumber("pollInterval", options.pollInterval, DEFAULTS.pollInterval, 1);
  const maxPollTime = checkNumber("maxPollTime", options.maxPollTime, DEFAULTS.maxPollTime, 0);
  const transport: Transport = createTransport({
    apiKey,
    baseURL: checkBaseURL(options.baseURL ?? DEFAULT_BASE_URL),
    timeout: checkNumber("timeout", options.timeout, DEFAULTS.timeout, 1),
    maxRetries: checkNumber("maxRetries", options.maxRetries, DEFAULTS.maxRetries, 0, true),
    retryBaseDelay: checkNumber("retryBaseDelay", options.retryBaseDelay, DEFAULTS.retryBaseDelay, 0),
    retryMaxDelay: checkNumber("retryMaxDelay", options.retryMaxDelay, DEFAULTS.retryMaxDelay, 0),
    headers: { ...options.headers },
    fetch: options.fetch,
  });

  async function call<T>(req: TransportRequest): Promise<T> {
    return (await transport.request<T>(req)).data;
  }

  function read<T>(path: string, scope: ApiKeyScope, signal: AbortSignal | undefined, query?: TransportRequest["query"]) {
    return call<T>({ method: "GET", path, scope, signal, ...(query === undefined ? {} : { query }) });
  }

  const jobs: JobsResource = {
    async create(body, opts = {}) {
      const idempotencyKey = checkIdempotencyKey(opts.idempotencyKey ?? randomUUID());
      const res = await transport.request<Job>({
        method: "POST",
        path: "/v1/jobs",
        body,
        headers: { "Idempotency-Key": idempotencyKey },
        scope: "jobs:write",
        signal: opts.signal,
      });
      return { job: res.data, replayed: res.status === 200 };
    },

    async get(id, opts = {}) {
      return read<Job>(`/v1/jobs/${pathId("job", id)}`, "jobs:read", opts.signal);
    },

    async cancel(id, opts = {}) {
      return call<Job>({
        method: "POST",
        path: `/v1/jobs/${pathId("job", id)}/cancel`,
        scope: "jobs:write",
        signal: opts.signal,
      });
    },

    async list(params = {}, opts = {}) {
      const { limit, cursor, status } = params;
      return read<JobList>("/v1/jobs", "jobs:read", opts.signal, { limit, cursor, status });
    },

    async *listAll(params = {}) {
      const { signal, ...query } = params;
      let cursor = query.cursor;
      do {
        const page = await jobs.list({ ...query, cursor }, { signal });
        yield* page.data;
        cursor = page.nextCursor ?? undefined;
      } while (cursor !== undefined);
    },

    async wait(id, opts = {}) {
      const interval = checkNumber("pollInterval", opts.pollInterval, pollInterval, 1);
      const budget = checkNumber("timeout", opts.timeout, maxPollTime, 0);
      const deadline = Date.now() + budget;
      for (;;) {
        const job = await jobs.get(id, { signal: opts.signal });
        if (isTerminalStatus(job.status)) return job;
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw new APITimeoutError(`Job ${job.id} is still ${job.status} after ${budget} ms`, { job });
        }
        await sleep(Math.min(interval, remaining), opts.signal);
      }
    },
  };

  const models: ModelsResource = {
    async list(opts = {}) {
      return read<ModelList>("/v1/models", "models:read", opts.signal);
    },

    async find(params = {}, opts = {}) {
      const { data } = await models.list(opts);
      const name = params.name?.toLowerCase();
      return data.filter(
        (m) =>
          (name === undefined || m.name.toLowerCase().includes(name)) &&
          (params.mode === undefined || m.mode === params.mode),
      );
    },
  };

  const assets: AssetsResource = {
    async get(id, opts = {}) {
      return read<Asset>(`/v1/assets/${pathId("asset", id)}`, "assets:read", opts.signal);
    },

    async download(id, opts = {}) {
      const deadline = Date.now() + maxPollTime;
      let asset = await assets.get(id, opts);
      while (asset.url === null) {
        if (opts.waitForUrl !== true) {
          throw new InfluenceError(
            `Asset ${asset.id} has no download URL yet (status ${asset.status}); pass { waitForUrl: true } to wait for it.`,
          );
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw new APITimeoutError(`Asset ${asset.id} still has no download URL after ${maxPollTime} ms`);
        }
        await sleep(Math.min(pollInterval, remaining), opts.signal);
        asset = await assets.get(id, opts);
      }
      return call<ArrayBuffer>({ method: "GET", path: asset.url, download: true, signal: opts.signal });
    },
  };

  return {
    jobs,
    models,
    assets,

    async subscribe(model, opts) {
      const { mode, input, webhook, idempotencyKey, signal, pollInterval: interval, timeout } = opts;
      const { job } = await jobs.create(
        { model, mode, input, ...(webhook === undefined ? {} : { webhook }) },
        { idempotencyKey, signal },
      );
      const done = isTerminalStatus(job.status)
        ? job
        : await jobs.wait(job.id, { pollInterval: interval, timeout, signal });
      if (done.status !== "completed") throw new JobFailedError(done);
      return done;
    },

    async me(opts = {}) {
      return read<Me>("/v1/me", "account:read", opts.signal);
    },

    async openapi(opts = {}) {
      return call<OpenAPIDocument>({ method: "GET", path: "/v1/openapi.json", auth: false, signal: opts.signal });
    },
  };
}

let configured: InfluenceClient | undefined;
let fromEnv: { key: string | undefined; client: InfluenceClient } | undefined;

/** Sets the options of the default {@link influence} client. Throws at once on an invalid key. */
export function config(options: ClientOptions): void {
  configured = createInfluenceClient(options);
}

function defaultClient(): InfluenceClient {
  if (configured !== undefined) return configured;
  const key = envApiKey();
  if (fromEnv === undefined || fromEnv.key !== key) fromEnv = { key, client: createInfluenceClient() };
  return fromEnv.client;
}

/**
 * The default client. It uses the options of {@link config}, or else reads `INFLUENCE_API_KEY`
 * on first use.
 */
export const influence: InfluenceClient = {
  get jobs() {
    return defaultClient().jobs;
  },
  get models() {
    return defaultClient().models;
  },
  get assets() {
    return defaultClient().assets;
  },
  // async, so a missing key rejects the returned promise instead of throwing synchronously.
  subscribe: async (model, options) => defaultClient().subscribe(model, options),
  me: async (options) => defaultClient().me(options),
  openapi: async (options) => defaultClient().openapi(options),
};
