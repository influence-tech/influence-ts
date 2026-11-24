import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APIConnectionError,
  APITimeoutError,
  InternalServerError,
  RateLimitError,
  createInfluenceClient,
} from "../src/index.js";
import {
  KEY,
  ME,
  MODEL_ID,
  UUID,
  clientWith,
  errorBody,
  hang,
  job,
  json,
  mockFetch,
  networkError,
  type MockFetch,
} from "./helpers.js";

const body = { model: MODEL_ID, mode: "t2v", input: { prompt: "A paper boat" } };
const serverError = () => json(503, errorBody("unavailable", "Service temporarily unavailable"));

beforeEach(() => {
  vi.useFakeTimers();
  // No jitter unless a test sets it: delays are then exactly base * 2^retry.
  vi.spyOn(Math, "random").mockReturnValue(0);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Advances the fake clock step by step and records the number of requests after each step. */
async function callsAfter(mock: MockFetch, steps: number[]): Promise<number[]> {
  const counts: number[] = [];
  for (const ms of steps) {
    await vi.advanceTimersByTimeAsync(ms);
    counts.push(mock.calls.length);
  }
  return counts;
}

describe("retries", () => {
  it("retries a 5xx with exponential backoff, capped by retryMaxDelay", async () => {
    const mock = mockFetch(serverError(), serverError(), serverError(), serverError(), json(200, ME));
    const client = clientWith(mock, { maxRetries: 4, retryBaseDelay: 500, retryMaxDelay: 3_000 });
    const promise = client.me();
    // Delays: 500, 1000, 2000, then 4000 capped to 3000.
    expect(await callsAfter(mock, [0, 499, 1, 999, 1, 1_999, 1, 2_999, 1])).toEqual([1, 1, 2, 2, 3, 3, 4, 4, 5]);
    await expect(promise).resolves.toEqual(ME);
  });

  it("adds jitter: up to 25% less than the computed delay", async () => {
    vi.spyOn(Math, "random").mockReturnValue(1);
    const mock = mockFetch(serverError(), json(200, ME));
    const promise = clientWith(mock, { maxRetries: 1, retryBaseDelay: 500 }).me();
    expect(await callsAfter(mock, [0, 374, 1])).toEqual([1, 1, 2]);
    await expect(promise).resolves.toEqual(ME);
  });

  it("retries 2 times by default, then throws the last error", async () => {
    const mock = mockFetch(serverError(), serverError(), json(500, errorBody("internal_error", "Boom")));
    const client = createInfluenceClient({ apiKey: KEY, fetch: mock.fetch });
    const settled = expect(client.me()).rejects.toMatchObject({ status: 500, code: "internal_error" });
    await vi.advanceTimersByTimeAsync(10_000);
    await settled;
    expect(mock.calls).toHaveLength(3);
  });

  it("retries network errors and throws APIConnectionError with the cause", async () => {
    const mock = mockFetch(networkError(), networkError());
    const promise = clientWith(mock, { maxRetries: 1 }).me();
    const settled = expect(promise).rejects.toBeInstanceOf(APIConnectionError);
    await vi.advanceTimersByTimeAsync(1_000);
    await settled;
    await expect(promise).rejects.toThrow(/ECONNREFUSED/);
    expect(mock.calls).toHaveLength(2);
  });

  it("aborts a request after `timeout`, retries it, then throws APITimeoutError", async () => {
    const mock = mockFetch(hang(), hang());
    const promise = clientWith(mock, { maxRetries: 1, timeout: 1_000, retryBaseDelay: 500 }).me();
    const settled = expect(promise).rejects.toBeInstanceOf(APITimeoutError);
    expect(await callsAfter(mock, [0, 999, 1, 499, 1])).toEqual([1, 1, 1, 1, 2]);
    expect(mock.calls[0]?.signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    await settled;
    await expect(promise).rejects.toThrow(/timed out after 1000 ms/);
  });

  it("retries a 408", async () => {
    const mock = mockFetch(json(408, errorBody("request_timeout", "Request timeout")), json(200, ME));
    const promise = clientWith(mock, { maxRetries: 1 }).me();
    await vi.advanceTimersByTimeAsync(500);
    await expect(promise).resolves.toEqual(ME);
    expect(mock.calls).toHaveLength(2);
  });

  it("waits the Retry-After seconds of a 429 instead of the backoff", async () => {
    const mock = mockFetch(
      json(429, errorBody("rate_limited", "Rate limit reached"), { "retry-after": "3" }),
      json(200, ME),
    );
    const promise = clientWith(mock, { maxRetries: 1, retryBaseDelay: 100 }).me();
    expect(await callsAfter(mock, [0, 2_999, 1])).toEqual([1, 1, 2]);
    await expect(promise).resolves.toEqual(ME);
  });

  it("understands a Retry-After HTTP date", async () => {
    vi.setSystemTime(new Date("2026-12-02T10:00:00.000Z"));
    const mock = mockFetch(
      json(503, errorBody("unavailable", "Maintenance"), { "retry-after": "Wed, 02 Dec 2026 10:00:05 GMT" }),
      json(200, ME),
    );
    const promise = clientWith(mock, { maxRetries: 1 }).me();
    expect(await callsAfter(mock, [0, 4_999, 1])).toEqual([1, 1, 2]);
    await expect(promise).resolves.toEqual(ME);
  });

  it("does not sleep through a Retry-After longer than a minute: the caller gets the RateLimitError", async () => {
    const mock = mockFetch(json(429, errorBody("rate_limited", "Rate limit reached"), { "retry-after": "120" }));
    const error = await clientWith(mock, { maxRetries: 3 }).me().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RateLimitError);
    expect((error as RateLimitError).retryAfter).toBe(120);
    expect(mock.calls).toHaveLength(1);
  });

  it.each([
    [400, "validation_failed"],
    [401, "api_key_invalid"],
    [402, "insufficient_credits"],
    [403, "insufficient_scope"],
    [404, "not_found"],
    [409, "job_webhook_secret_required"],
    [422, "prompt_blocked"],
  ])("never retries a %i", async (status, code) => {
    const mock = mockFetch(json(status, errorBody(code, "No")));
    await expect(clientWith(mock, { maxRetries: 3 }).jobs.create(body)).rejects.toMatchObject({ status, code });
    expect(mock.calls).toHaveLength(1);
  });

  it("does not retry with maxRetries: 0", async () => {
    const mock = mockFetch(serverError());
    await expect(clientWith(mock, { maxRetries: 0 }).me()).rejects.toBeInstanceOf(InternalServerError);
    expect(mock.calls).toHaveLength(1);
  });
});

describe("abort", () => {
  it("stops during the backoff and sends nothing more", async () => {
    const mock = mockFetch(serverError(), json(200, ME));
    const controller = new AbortController();
    const promise = clientWith(mock, { maxRetries: 2 }).me({ signal: controller.signal });
    const settled = expect(promise).rejects.toHaveProperty("name", "AbortError");
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    await settled;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mock.calls).toHaveLength(1);
  });

  it("cancels the request in flight, with the caller's reason, and does not retry it", async () => {
    const mock = mockFetch(hang(), json(200, ME));
    const controller = new AbortController();
    const promise = clientWith(mock, { maxRetries: 2 }).me({ signal: controller.signal });
    const settled = expect(promise).rejects.toBe("user left");
    await vi.advanceTimersByTimeAsync(10);
    controller.abort("user left");
    await settled;
    expect(mock.calls[0]?.signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mock.calls).toHaveLength(1);
  });

  it("sends nothing when the signal is already aborted", async () => {
    const mock = mockFetch(json(200, ME));
    await expect(clientWith(mock).me({ signal: AbortSignal.abort() })).rejects.toHaveProperty("name", "AbortError");
    expect(mock.calls).toHaveLength(0);
  });
});

describe("idempotency", () => {
  it("generates a UUID key and sends the same one on every retry of a create", async () => {
    const mock = mockFetch(serverError(), networkError(), json(202, job()));
    const promise = clientWith(mock, { maxRetries: 2 }).jobs.create(body);
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(promise).resolves.toEqual({ job: job(), replayed: false });
    const keys = mock.calls.map((c) => c.headers.get("idempotency-key"));
    expect(keys).toHaveLength(3);
    expect(keys[0]).toMatch(UUID);
    expect(new Set(keys).size).toBe(1);
  });

  it("keeps a given key across retries, and reports the 200 replay", async () => {
    const mock = mockFetch(serverError(), json(200, job({ status: "processing" })));
    const promise = clientWith(mock, { maxRetries: 1 }).jobs.create(body, { idempotencyKey: "invoice-2026-0042" });
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(promise).resolves.toMatchObject({ replayed: true });
    expect(mock.calls.map((c) => c.headers.get("idempotency-key"))).toEqual(["invoice-2026-0042", "invoice-2026-0042"]);
  });

  it("uses a new key for each separate create call", async () => {
    const mock = mockFetch(json(202, job()), json(202, job()));
    const client = clientWith(mock);
    await client.jobs.create(body);
    await client.jobs.create(body);
    const [a, b] = mock.calls.map((c) => c.headers.get("idempotency-key"));
    expect(a).not.toBe(b);
  });

  it.each(["short", "has space here", "x".repeat(129), "emoji-\u{1F600}-key"])(
    "refuses the key %j before sending anything",
    async (idempotencyKey) => {
      const mock = mockFetch();
      await expect(clientWith(mock).jobs.create(body, { idempotencyKey })).rejects.toThrow(/Invalid idempotencyKey/);
      expect(mock.calls).toHaveLength(0);
    },
  );
});
