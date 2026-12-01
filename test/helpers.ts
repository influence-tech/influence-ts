import { vi } from "vitest";
import { createInfluenceClient, type Asset, type ClientOptions, type Job, type Me, type Model } from "../src/index.js";

export const KEY = "ik_test_k7f3a9_9QxWm2LrTz8VbN4pHc6s";
export const JOB_ID = "8d2e6f14-3c5a-4b7e-9f20-6a1d3c5e7b90";
export const MODEL_ID = "3f1c2a9e-5b7d-4c8e-9a1f-2d6b8e4c7a10";
export const ASSET_ID = "0c9b8a7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
export const REQUEST_ID = "req_01JD8Y7K3M2N4P5Q6R7S8T9V0W";
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** One request as the mock fetch saw it. */
export interface Call {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
  signal: AbortSignal | undefined;
}

export type Reply = Response | Error | ((call: Call) => Response | Promise<Response>);

export interface MockFetch {
  fetch: typeof fetch;
  calls: Call[];
  /** Replies not consumed yet. */
  pending(): number;
}

function record(input: string | URL | Request, init: RequestInit = {}): Call {
  return {
    url: String(input),
    method: init.method ?? "GET",
    headers: new Headers(init.headers),
    body: typeof init.body === "string" ? (JSON.parse(init.body) as unknown) : undefined,
    signal: init.signal ?? undefined,
  };
}

async function play(reply: Reply, call: Call): Promise<Response> {
  if (reply instanceof Error) throw reply;
  return typeof reply === "function" ? reply(call) : reply;
}

/** A fetch that answers with `replies` in order, and fails the test on an extra request. */
export function mockFetch(...replies: Reply[]): MockFetch {
  const calls: Call[] = [];
  const queue = [...replies];
  const fn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const call = record(input, init);
    calls.push(call);
    const next = queue.shift();
    if (next === undefined) throw new Error(`mockFetch: unexpected ${call.method} ${call.url}`);
    return play(next, call);
  });
  return { fetch: fn as unknown as typeof fetch, calls, pending: () => queue.length };
}

/** A fetch that answers every request with `handler`. */
export function routeFetch(handler: (call: Call) => Response | Promise<Response>): MockFetch {
  const calls: Call[] = [];
  const fn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const call = record(input, init);
    calls.push(call);
    return play(handler, call);
  });
  return { fetch: fn as unknown as typeof fetch, calls, pending: () => 0 };
}

/** A reply that never settles until the request is aborted. */
export function hang(): Reply {
  return (call) =>
    new Promise<Response>((_, reject) => {
      call.signal?.addEventListener("abort", () => reject(call.signal?.reason), { once: true });
    });
}

/** The error undici throws when the connection fails. */
export function networkError(): Error {
  return new TypeError("fetch failed", {
    cause: Object.assign(new Error("connect ECONNREFUSED 203.0.113.7:443"), { code: "ECONNREFUSED" }),
  });
}

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });
}

export function errorBody(code: string, message: string, extra: Record<string, unknown> = {}) {
  return { error: { code, message, ...extra }, requestId: REQUEST_ID };
}

export function job(overrides: Partial<Job> = {}): Job {
  return {
    id: JOB_ID,
    object: "job",
    status: "queued",
    model: MODEL_ID,
    mode: "t2v",
    credits: 105,
    outputs: [],
    error: null,
    webhook: null,
    createdAt: "2026-12-01T12:00:00.000Z",
    completedAt: null,
    ...overrides,
  };
}

export function completedJob(overrides: Partial<Job> = {}): Job {
  return job({
    status: "completed",
    outputs: [{ assetId: ASSET_ID, kind: "video" }],
    completedAt: "2026-12-01T12:01:30.000Z",
    ...overrides,
  });
}

export function model(overrides: Partial<Model> = {}): Model {
  return {
    id: MODEL_ID,
    object: "model",
    name: "Kling 2.1 Video",
    mode: "t2v",
    outputKind: "video",
    inputSchema: { type: "object", properties: { prompt: { type: "string" }, duration: { type: "integer" } } },
    credits: 105,
    locked: false,
    degraded: false,
    ...overrides,
  };
}

export function asset(overrides: Partial<Asset> = {}): Asset {
  return {
    id: ASSET_ID,
    object: "asset",
    kind: "video",
    status: "ready",
    mime: "video/mp4",
    bytes: 4,
    width: 1280,
    height: 720,
    durationMs: 5000,
    aiLabel: true,
    jobId: JOB_ID,
    createdAt: "2026-12-01T12:01:29.000Z",
    url: "https://cdn.influence.tech/o/0c9b8a7d.mp4?X-Amz-Signature=abc123&X-Amz-Expires=300",
    ...overrides,
  };
}

export const ME: Me = {
  object: "me",
  org: { id: "6a1d3c5e-7b90-4d2e-8f14-3c5a4b7e9f20" },
  key: {
    id: "c5e7b908-d2e6-4f14-a3c5-4b7e9f206a1d",
    name: "CI renderer",
    display: "ik_test_k7f3a9_...c6s",
    scopes: ["jobs:read", "jobs:write", "models:read", "assets:read", "account:read"],
    rateLimitPerMinute: 120,
  },
  balance: { available: 12_500, held: 105, debt: 0 },
};

/** A client on a mock fetch; retries are off unless the test enables them. */
export function clientWith(mock: MockFetch, options: ClientOptions = {}) {
  return createInfluenceClient({ apiKey: KEY, fetch: mock.fetch, maxRetries: 0, ...options });
}
