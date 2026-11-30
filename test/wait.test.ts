import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APITimeoutError, JobFailedError, type JobStatus } from "../src/index.js";
import {
  ASSET_ID,
  JOB_ID,
  MODEL_ID,
  clientWith,
  completedJob,
  errorBody,
  job,
  json,
  mockFetch,
  type MockFetch,
} from "./helpers.js";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function callsAfter(mock: MockFetch, steps: number[]): Promise<number[]> {
  const counts: number[] = [];
  for (const ms of steps) {
    await vi.advanceTimersByTimeAsync(ms);
    counts.push(mock.calls.length);
  }
  return counts;
}

describe("jobs.wait", () => {
  it("polls at pollInterval until the job is completed", async () => {
    const mock = mockFetch(json(200, job()), json(200, job({ status: "processing" })), json(200, completedJob()));
    const promise = clientWith(mock).jobs.wait(JOB_ID, { pollInterval: 1_000 });
    expect(await callsAfter(mock, [0, 999, 1, 999, 1])).toEqual([1, 1, 2, 2, 3]);
    await expect(promise).resolves.toEqual(completedJob());
    expect(mock.calls.every((c) => c.url === `https://api.influence.tech/v1/jobs/${JOB_ID}`)).toBe(true);
  });

  it("uses the client's pollInterval by default", async () => {
    const mock = mockFetch(json(200, job()), json(200, completedJob()));
    const promise = clientWith(mock, { pollInterval: 250 }).jobs.wait(JOB_ID);
    expect(await callsAfter(mock, [0, 249, 1])).toEqual([1, 1, 2]);
    await expect(promise).resolves.toMatchObject({ status: "completed" });
  });

  it.each<JobStatus>(["completed", "failed", "canceled", "expired"])("stops at %s and returns the job", async (status) => {
    const mock = mockFetch(json(200, job({ status })));
    await expect(clientWith(mock).jobs.wait(JOB_ID)).resolves.toMatchObject({ status });
    expect(mock.calls).toHaveLength(1);
  });

  it("keeps polling through submitted and processing", async () => {
    const mock = mockFetch(
      json(200, job({ status: "submitted" })),
      json(200, job({ status: "processing" })),
      json(200, job({ status: "failed", error: { code: "provider_error", retryable: true } })),
    );
    const promise = clientWith(mock).jobs.wait(JOB_ID, { pollInterval: 10 });
    await vi.advanceTimersByTimeAsync(20);
    await expect(promise).resolves.toMatchObject({ status: "failed" });
  });

  it("throws APITimeoutError with the last job state after `timeout`", async () => {
    const processing = () => json(200, job({ status: "processing" }));
    const mock = mockFetch(processing(), processing(), processing(), processing());
    const promise = clientWith(mock).jobs.wait(JOB_ID, { pollInterval: 1_000, timeout: 2_500 });
    const error = promise.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(2_500);
    const thrown = await error;
    expect(thrown).toBeInstanceOf(APITimeoutError);
    expect((thrown as APITimeoutError).job?.status).toBe("processing");
    expect((thrown as Error).message).toMatch(/still processing after 2500 ms/);
    // Polls at 0, 1000, 2000 and a last one at the deadline.
    expect(mock.calls).toHaveLength(4);
  });

  it("uses the client's maxPollTime as the default timeout", async () => {
    const mock = mockFetch(json(200, job()), json(200, job()));
    const promise = clientWith(mock, { pollInterval: 1_000, maxPollTime: 1_000 }).jobs.wait(JOB_ID);
    const settled = expect(promise).rejects.toBeInstanceOf(APITimeoutError);
    await vi.advanceTimersByTimeAsync(1_000);
    await settled;
  });

  it("stops at once on abort, between two polls", async () => {
    const mock = mockFetch(json(200, job()), json(200, completedJob()));
    const controller = new AbortController();
    const promise = clientWith(mock).jobs.wait(JOB_ID, { pollInterval: 1_000, signal: controller.signal });
    const settled = expect(promise).rejects.toHaveProperty("name", "AbortError");
    await vi.advanceTimersByTimeAsync(500);
    controller.abort();
    await settled;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(mock.calls).toHaveLength(1);
  });

  it("rides out a transient 503 while polling when retries are on", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const mock = mockFetch(
      json(200, job({ status: "processing" })),
      json(503, errorBody("unavailable", "Try again")),
      json(200, completedJob()),
    );
    const promise = clientWith(mock, { maxRetries: 1, retryBaseDelay: 100 }).jobs.wait(JOB_ID, { pollInterval: 1_000 });
    await vi.advanceTimersByTimeAsync(1_100);
    await expect(promise).resolves.toMatchObject({ status: "completed" });
    expect(mock.calls).toHaveLength(3);
  });
});

describe("subscribe", () => {
  const input = { prompt: "A paper boat drifting down a rainy street at dusk", duration: 5 };

  it("creates the job, waits, and returns it completed", async () => {
    const mock = mockFetch(
      json(202, job({ webhook: "https://example.com/hooks/jobs" })),
      json(200, job({ status: "processing" })),
      json(200, completedJob()),
    );
    const promise = clientWith(mock).subscribe(MODEL_ID, {
      mode: "t2v",
      input,
      webhook: "https://example.com/hooks/jobs",
      idempotencyKey: "render-0001-final",
      pollInterval: 500,
    });
    await vi.advanceTimersByTimeAsync(1_000);
    const done = await promise;
    expect(done.status).toBe("completed");
    expect(done.outputs).toEqual([{ assetId: ASSET_ID, kind: "video" }]);
    const [create, ...polls] = mock.calls;
    expect(create?.method).toBe("POST");
    expect(create?.body).toEqual({ model: MODEL_ID, mode: "t2v", input, webhook: "https://example.com/hooks/jobs" });
    expect(create?.headers.get("idempotency-key")).toBe("render-0001-final");
    expect(polls.map((c) => c.url)).toEqual([
      `https://api.influence.tech/v1/jobs/${JOB_ID}`,
      `https://api.influence.tech/v1/jobs/${JOB_ID}`,
    ]);
  });

  it("omits webhook from the body when not given", async () => {
    const mock = mockFetch(json(202, job()), json(200, completedJob()));
    const promise = clientWith(mock, { pollInterval: 10 }).subscribe(MODEL_ID, { mode: "t2v", input });
    await vi.advanceTimersByTimeAsync(10);
    await promise;
    expect(mock.calls[0]?.body).toEqual({ model: MODEL_ID, mode: "t2v", input });
  });

  it("does not poll a replayed job that is already completed", async () => {
    const mock = mockFetch(json(200, completedJob()));
    await expect(
      clientWith(mock).subscribe(MODEL_ID, { mode: "t2v", input, idempotencyKey: "render-0001-final" }),
    ).resolves.toMatchObject({ status: "completed" });
    expect(mock.calls).toHaveLength(1);
  });

  it("throws JobFailedError with the job's code and retryable for a failed job", async () => {
    const failed = job({ status: "failed", error: { code: "provider_timeout", retryable: true }, completedAt: "2026-12-01T12:03:00.000Z" });
    const mock = mockFetch(json(202, job()), json(200, failed));
    const promise = clientWith(mock, { pollInterval: 10 }).subscribe(MODEL_ID, { mode: "t2v", input });
    const error = promise.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10);
    const thrown = (await error) as JobFailedError;
    expect(thrown).toBeInstanceOf(JobFailedError);
    expect(thrown).toMatchObject({ code: "provider_timeout", retryable: true, job: failed });
    expect(thrown.message).toBe(`Job ${JOB_ID} ended as failed (provider_timeout)`);
  });

  it.each<JobStatus>(["canceled", "expired"])("throws JobFailedError for a %s job", async (status) => {
    const mock = mockFetch(json(202, job()), json(200, job({ status })));
    const promise = clientWith(mock, { pollInterval: 10 }).subscribe(MODEL_ID, { mode: "t2v", input });
    const error = promise.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10);
    expect(await error).toMatchObject({ name: "JobFailedError", code: status, retryable: false, job: { status } });
  });

  it("throws APITimeoutError when the job outlives `timeout`", async () => {
    const mock = mockFetch(json(202, job()), json(200, job({ status: "processing" })), json(200, job({ status: "processing" })));
    const promise = clientWith(mock).subscribe(MODEL_ID, { mode: "t2v", input, pollInterval: 1_000, timeout: 1_000 });
    const settled = expect(promise).rejects.toBeInstanceOf(APITimeoutError);
    await vi.advanceTimersByTimeAsync(1_000);
    await settled;
  });

  it("stops on abort while waiting", async () => {
    const mock = mockFetch(json(202, job()), json(200, job({ status: "processing" })));
    const controller = new AbortController();
    const promise = clientWith(mock).subscribe(MODEL_ID, {
      mode: "t2v",
      input,
      pollInterval: 1_000,
      signal: controller.signal,
    });
    const settled = expect(promise).rejects.toHaveProperty("name", "AbortError");
    await vi.advanceTimersByTimeAsync(500);
    expect(mock.calls).toHaveLength(2);
    controller.abort();
    await settled;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(mock.calls).toHaveLength(2);
  });

  it("passes API errors of the create through", async () => {
    const mock = mockFetch(json(402, errorBody("insufficient_credits", "Not enough credits")));
    await expect(clientWith(mock).subscribe(MODEL_ID, { mode: "t2v", input })).rejects.toMatchObject({
      name: "InsufficientCreditsError",
      status: 402,
    });
  });
});
