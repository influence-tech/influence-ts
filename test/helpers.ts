import { vi } from "vitest";
import { createInfluenceClient, type ClientOptions, type Job, type Model } from "../src/index.js";

export const KEY = "ik_test_k7f3a9_9QxWm2LrTz8VbN4pHc6s";
export const JOB_ID = "8d2e6f14-3c5a-4b7e-9f20-6a1d3c5e7b90";
export const MODEL_ID = "3f1c2a9e-5b7d-4c8e-9a1f-2d6b8e4c7a10";
export const ASSET_ID = "0c9b8a7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
export const REQUEST_ID = "req_01JD8Y7K3M2N4P5Q6R7S8T9V0W";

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

/** A client on a mock fetch. */
export function clientWith(mock: MockFetch, options: ClientOptions = {}) {
  return createInfluenceClient({ apiKey: KEY, fetch: mock.fetch, ...options });
}
