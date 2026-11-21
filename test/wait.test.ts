import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APITimeoutError, type JobStatus } from "../src/index.js";
import { JOB_ID, clientWith, completedJob, errorBody, job, json, mockFetch, type MockFetch } from "./helpers.js";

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
