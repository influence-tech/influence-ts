import { createTransport, type Transport, type TransportRequest } from "./core.js";
import { InfluenceError } from "./errors.js";
import {
  type Asset,
  type CreateJobRequest,
  type Job,
  type JobList,
  type ListJobsParams,
  type Me,
  type Model,
  type ModelList,
} from "./types.js";

/** Options of {@link createInfluenceClient}. */
export interface ClientOptions {
  /** An org API key (`ik_live_...` or `ik_test_...`). */
  apiKey?: string;
  /** API origin. Default `https://api.influence.tech`. */
  baseURL?: string;
  /** Time limit of one HTTP request, in milliseconds. Default 60000. */
  timeout?: number;
  /** Extra headers sent with every API request. */
  headers?: Record<string, string>;
  /** A fetch implementation. Default: the global fetch. */
  fetch?: typeof fetch;
}

/** Per-call options. */
export interface RequestOptions {
  /** Aborts the call. */
  signal?: AbortSignal;
}

export interface FindModelsParams {
  /** Case-insensitive part of the model name. */
  name?: string;
  /** Exact mode, such as `t2i` or `i2v`. */
  mode?: string;
}

export interface JobsResource {
  /** POST /v1/jobs: starts a job and holds its credits. */
  create(body: CreateJobRequest, options?: RequestOptions): Promise<Job>;
  /** GET /v1/jobs/{id}. */
  get(id: string, options?: RequestOptions): Promise<Job>;
  /** POST /v1/jobs/{id}/cancel: a queued job is canceled at once and its credits released. */
  cancel(id: string, options?: RequestOptions): Promise<Job>;
  /** GET /v1/jobs: one page, newest first. */
  list(params?: ListJobsParams, options?: RequestOptions): Promise<JobList>;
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
}

export interface InfluenceClient {
  readonly jobs: JobsResource;
  readonly models: ModelsResource;
  readonly assets: AssetsResource;
  /** GET /v1/me: the calling key, its org and the credit balance. */
  me(options?: RequestOptions): Promise<Me>;
}

export const DEFAULT_BASE_URL = "https://api.influence.tech";

const DEFAULTS = {
  timeout: 60_000,
} as const;

function checkApiKey(apiKey: string | undefined): string {
  if (apiKey === undefined) {
    throw new InfluenceError("Missing API key: pass apiKey to createInfluenceClient().");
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

/** Creates a client. Several clients with different keys can live side by side. */
export function createInfluenceClient(options: ClientOptions = {}): InfluenceClient {
  const apiKey = checkApiKey(options.apiKey);
  const transport: Transport = createTransport({
    apiKey,
    baseURL: checkBaseURL(options.baseURL ?? DEFAULT_BASE_URL),
    timeout: checkNumber("timeout", options.timeout, DEFAULTS.timeout, 1),
    headers: { ...options.headers },
    fetch: options.fetch,
  });

  async function call<T>(req: TransportRequest): Promise<T> {
    return (await transport.request<T>(req)).data;
  }

  function read<T>(path: string, signal: AbortSignal | undefined, query?: TransportRequest["query"]) {
    return call<T>({ method: "GET", path, signal, ...(query === undefined ? {} : { query }) });
  }

  const jobs: JobsResource = {
    async create(body, opts = {}) {
      return call<Job>({
        method: "POST",
        path: "/v1/jobs",
        body,
        signal: opts.signal,
      });
    },

    async get(id, opts = {}) {
      return read<Job>(`/v1/jobs/${pathId("job", id)}`, opts.signal);
    },

    async cancel(id, opts = {}) {
      return call<Job>({
        method: "POST",
        path: `/v1/jobs/${pathId("job", id)}/cancel`,
        signal: opts.signal,
      });
    },

    async list(params = {}, opts = {}) {
      const { limit, cursor, status } = params;
      return read<JobList>("/v1/jobs", opts.signal, { limit, cursor, status });
    },
  };

  const models: ModelsResource = {
    async list(opts = {}) {
      return read<ModelList>("/v1/models", opts.signal);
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
      return read<Asset>(`/v1/assets/${pathId("asset", id)}`, opts.signal);
    },
  };

  return {
    jobs,
    models,
    assets,

    async me(opts = {}) {
      return read<Me>("/v1/me", opts.signal);
    },
  };
}
