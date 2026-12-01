import { afterEach, describe, expect, it, vi } from "vitest";
import { APITimeoutError, InfluenceError, NotFoundError, type OpenAPIDocument } from "../src/index.js";
import {
  ASSET_ID,
  JOB_ID,
  KEY,
  ME,
  MODEL_ID,
  asset,
  clientWith,
  completedJob,
  errorBody,
  job,
  json,
  mockFetch,
  model,
} from "./helpers.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("jobs", () => {
  it("create posts the body as JSON and returns the job with replayed=false on 202", async () => {
    const created = job({ webhook: "https://example.com/hooks/jobs" });
    const mock = mockFetch(json(202, created));
    const body = {
      model: MODEL_ID,
      mode: "t2v",
      input: { prompt: "A paper boat drifting down a rainy street at dusk", duration: 5 },
      webhook: "https://example.com/hooks/jobs",
    };
    const result = await clientWith(mock).jobs.create(body, { idempotencyKey: "order-1234-render" });
    expect(result).toEqual({ job: created, replayed: false });
    const [call] = mock.calls;
    expect(call?.method).toBe("POST");
    expect(call?.url).toBe("https://api.influence.tech/v1/jobs");
    expect(call?.body).toEqual(body);
    expect(call?.headers.get("content-type")).toBe("application/json");
    expect(call?.headers.get("idempotency-key")).toBe("order-1234-render");
  });

  it("create reports replayed=true on a 200 replay", async () => {
    const mock = mockFetch(json(200, job({ status: "processing" })));
    const result = await clientWith(mock).jobs.create(
      { model: MODEL_ID, mode: "t2i", input: { prompt: "x" } },
      { idempotencyKey: "order-1234-render" },
    );
    expect(result.replayed).toBe(true);
    expect(result.job.status).toBe("processing");
  });

  it("get reads one job", async () => {
    const mock = mockFetch(json(200, completedJob()));
    await expect(clientWith(mock).jobs.get(JOB_ID)).resolves.toEqual(completedJob());
    expect(mock.calls[0]?.method).toBe("GET");
    expect(mock.calls[0]?.url).toBe(`https://api.influence.tech/v1/jobs/${JOB_ID}`);
  });

  it("get escapes the id so it cannot change the path", async () => {
    const mock = mockFetch(json(404, errorBody("not_found", "Job not found")));
    await expect(clientWith(mock).jobs.get("../me?x=1")).rejects.toBeInstanceOf(NotFoundError);
    expect(mock.calls[0]?.url).toBe("https://api.influence.tech/v1/jobs/..%2Fme%3Fx%3D1");
  });

  it("get refuses an empty id without a request", async () => {
    const mock = mockFetch();
    await expect(clientWith(mock).jobs.get("")).rejects.toThrow(/Invalid job id/);
    expect(mock.calls).toHaveLength(0);
  });

  it("cancel posts to /cancel and returns the job", async () => {
    const canceled = job({ status: "canceled", completedAt: "2026-12-01T12:00:05.000Z" });
    const mock = mockFetch(json(202, canceled));
    await expect(clientWith(mock).jobs.cancel(JOB_ID)).resolves.toEqual(canceled);
    expect(mock.calls[0]?.method).toBe("POST");
    expect(mock.calls[0]?.url).toBe(`https://api.influence.tech/v1/jobs/${JOB_ID}/cancel`);
    expect(mock.calls[0]?.body).toBeUndefined();
  });

  it("list sends limit, cursor and status as query parameters", async () => {
    const page = { object: "list", data: [completedJob()], nextCursor: "eyJpZCI6IjhkMmUifQ" };
    const mock = mockFetch(json(200, page), json(200, { object: "list", data: [], nextCursor: null }));
    const client = clientWith(mock);
    await expect(client.jobs.list({ limit: 25, cursor: "abc", status: "completed" })).resolves.toEqual(page);
    expect(mock.calls[0]?.url).toBe("https://api.influence.tech/v1/jobs?limit=25&cursor=abc&status=completed");
    await client.jobs.list();
    expect(mock.calls[1]?.url).toBe("https://api.influence.tech/v1/jobs");
  });
});

describe("jobs.listAll", () => {
  const ids = ["a", "b", "c", "d", "e"].map((c) => `${c.repeat(8)}-3c5a-4b7e-9f20-6a1d3c5e7b90`);

  it("follows nextCursor across pages and keeps the filters", async () => {
    const mock = mockFetch(
      json(200, { object: "list", data: [job({ id: ids[0]! }), job({ id: ids[1]! })], nextCursor: "c1" }),
      json(200, { object: "list", data: [job({ id: ids[2]! }), job({ id: ids[3]! })], nextCursor: "c2" }),
      json(200, { object: "list", data: [job({ id: ids[4]! })], nextCursor: null }),
    );
    const seen: string[] = [];
    for await (const j of clientWith(mock).jobs.listAll({ limit: 2, status: "queued" })) seen.push(j.id);
    expect(seen).toEqual(ids);
    expect(mock.calls.map((c) => new URL(c.url).search)).toEqual([
      "?limit=2&status=queued",
      "?limit=2&cursor=c1&status=queued",
      "?limit=2&cursor=c2&status=queued",
    ]);
  });

  it("stops after one empty page", async () => {
    const mock = mockFetch(json(200, { object: "list", data: [], nextCursor: null }));
    const seen: unknown[] = [];
    for await (const j of clientWith(mock).jobs.listAll()) seen.push(j);
    expect(seen).toEqual([]);
    expect(mock.calls).toHaveLength(1);
  });

  it("fetches lazily: breaking out does not load the next page", async () => {
    const mock = mockFetch(
      json(200, { object: "list", data: [job({ id: ids[0]! }), job({ id: ids[1]! })], nextCursor: "c1" }),
    );
    for await (const j of clientWith(mock).jobs.listAll()) {
      expect(j.id).toBe(ids[0]);
      break;
    }
    expect(mock.calls).toHaveLength(1);
  });

  it("starts from a given cursor", async () => {
    const mock = mockFetch(json(200, { object: "list", data: [job()], nextCursor: null }));
    const seen: unknown[] = [];
    for await (const j of clientWith(mock).jobs.listAll({ cursor: "c9" })) seen.push(j);
    expect(seen).toHaveLength(1);
    expect(mock.calls[0]?.url).toBe("https://api.influence.tech/v1/jobs?cursor=c9");
  });
});

describe("models", () => {
  const catalogue = {
    object: "list",
    data: [
      model(),
      model({ id: "11111111-2222-4333-8444-555555555555", name: "Flux Pro Image", mode: "t2i", outputKind: "image", credits: 8 }),
      model({ id: "66666666-7777-4888-9999-000000000000", name: "Kling 2.1 Animate", mode: "i2v", locked: true }),
    ],
  };

  it("list returns the catalogue", async () => {
    const mock = mockFetch(json(200, catalogue));
    await expect(clientWith(mock).models.list()).resolves.toEqual(catalogue);
    expect(mock.calls[0]?.url).toBe("https://api.influence.tech/v1/models");
  });

  it("find filters by part of the name (any case) and by exact mode", async () => {
    const mock = mockFetch(json(200, catalogue), json(200, catalogue), json(200, catalogue), json(200, catalogue));
    const client = clientWith(mock);
    expect((await client.models.find({ name: "kling" })).map((m) => m.mode)).toEqual(["t2v", "i2v"]);
    expect((await client.models.find({ mode: "t2i" })).map((m) => m.name)).toEqual(["Flux Pro Image"]);
    expect(await client.models.find({ name: "KLING", mode: "i2v" })).toHaveLength(1);
    expect(await client.models.find()).toHaveLength(3);
  });
});

describe("assets", () => {
  const bytes = new Uint8Array([0x00, 0x00, 0x00, 0x18]);

  it("get reads one asset", async () => {
    const mock = mockFetch(json(200, asset()));
    await expect(clientWith(mock).assets.get(ASSET_ID)).resolves.toEqual(asset());
    expect(mock.calls[0]?.url).toBe(`https://api.influence.tech/v1/assets/${ASSET_ID}`);
  });

  it("download fetches the signed URL without the API key and returns an ArrayBuffer", async () => {
    const mock = mockFetch(json(200, asset()), new Response(bytes, { status: 200, headers: { "content-type": "video/mp4" } }));
    const data = await clientWith(mock).assets.download(ASSET_ID);
    expect(data).toBeInstanceOf(ArrayBuffer);
    expect([...new Uint8Array(data)]).toEqual([...bytes]);
    const download = mock.calls[1];
    expect(download?.url).toBe(asset().url);
    expect(download?.headers.get("authorization")).toBeNull();
    expect(JSON.stringify([...(download?.headers.entries() ?? [])])).not.toContain(KEY);
  });

  it("download throws a clear error when the URL is not ready and waitForUrl is not set", async () => {
    const mock = mockFetch(json(200, asset({ status: "processing", url: null })));
    await expect(clientWith(mock).assets.download(ASSET_ID)).rejects.toThrow(/waitForUrl/);
    expect(mock.calls).toHaveLength(1);
  });

  it("download with waitForUrl polls until the asset has a URL", async () => {
    vi.useFakeTimers();
    const mock = mockFetch(
      json(200, asset({ status: "processing", url: null })),
      json(200, asset({ status: "processing", url: null })),
      json(200, asset()),
      new Response(bytes),
    );
    const promise = clientWith(mock, { pollInterval: 1_000 }).assets.download(ASSET_ID, { waitForUrl: true });
    await vi.advanceTimersByTimeAsync(999);
    expect(mock.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(mock.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1_000);
    const data = await promise;
    expect(data.byteLength).toBe(4);
    expect(mock.calls).toHaveLength(4);
  });

  it("download with waitForUrl gives up after maxPollTime", async () => {
    vi.useFakeTimers();
    const pending = () => json(200, asset({ status: "processing", url: null }));
    const mock = mockFetch(pending(), pending(), pending(), pending());
    const promise = clientWith(mock, { pollInterval: 1_000, maxPollTime: 2_500 }).assets.download(ASSET_ID, {
      waitForUrl: true,
    });
    const settled = expect(promise).rejects.toBeInstanceOf(APITimeoutError);
    await vi.advanceTimersByTimeAsync(2_500);
    await settled;
    expect(mock.calls).toHaveLength(4);
  });

  it("download with waitForUrl stops on abort", async () => {
    vi.useFakeTimers();
    const mock = mockFetch(json(200, asset({ status: "processing", url: null })));
    const controller = new AbortController();
    const promise = clientWith(mock).assets.download(ASSET_ID, { waitForUrl: true, signal: controller.signal });
    const settled = expect(promise).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(10);
    controller.abort();
    await settled;
    expect(mock.calls).toHaveLength(1);
  });

  it("download maps an expired signed URL to an APIError", async () => {
    const mock = mockFetch(
      json(200, asset()),
      new Response("<Error><Code>AccessDenied</Code><Message>Request has expired</Message></Error>", { status: 403 }),
    );
    await expect(clientWith(mock).assets.download(ASSET_ID)).rejects.toMatchObject({ status: 403 });
  });
});

describe("me and openapi", () => {
  it("me returns the key, org and balance", async () => {
    const mock = mockFetch(json(200, ME));
    const me = await clientWith(mock).me();
    expect(me.balance.available).toBe(12_500);
    expect(mock.calls[0]?.url).toBe("https://api.influence.tech/v1/me");
  });

  it("openapi fetches the public document without the key", async () => {
    const doc: OpenAPIDocument = {
      openapi: "3.1.0",
      info: { title: "Influence REST API", version: "1.0.0" },
      paths: { "/jobs": {} },
    };
    const mock = mockFetch(json(200, doc));
    await expect(clientWith(mock).openapi()).resolves.toEqual(doc);
    const [call] = mock.calls;
    expect(call?.url).toBe("https://api.influence.tech/v1/openapi.json");
    expect(call?.headers.get("authorization")).toBeNull();
    expect(call?.headers.get("user-agent")).toMatch(/^influence-ts\//);
  });

  it("refuses a 2xx body that is not JSON", async () => {
    const mock = mockFetch(new Response("<html>gateway</html>", { status: 200 }));
    const error = await clientWith(mock).me().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InfluenceError);
    expect((error as Error).message).toMatch(/not JSON/);
  });
});
