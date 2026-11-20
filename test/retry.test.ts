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
  clientWith,
  errorBody,
  hang,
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
