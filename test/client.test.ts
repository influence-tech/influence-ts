import { describe, expect, it } from "vitest";
import {
  DEFAULT_BASE_URL,
  InfluenceError,
  USER_AGENT,
  VERSION,
  createInfluenceClient,
} from "../src/index.js";
import { KEY, ME, clientWith, json, mockFetch } from "./helpers.js";

describe("createInfluenceClient", () => {
  it("sends the key as a Bearer token, never in the URL, with the library User-Agent", async () => {
    const mock = mockFetch(json(200, ME));
    await clientWith(mock).me();
    const [call] = mock.calls;
    expect(call?.url).toBe("https://api.influence.tech/v1/me");
    expect(call?.url).not.toContain(KEY);
    expect(call?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(call?.headers.get("user-agent")).toBe(`influence-ts/${VERSION}`);
    expect(USER_AGENT).toBe("influence-ts/0.1.0");
    expect(call?.headers.get("accept")).toBe("application/json");
  });

  it("defaults to https://api.influence.tech and accepts a custom origin with or without /v1", async () => {
    expect(DEFAULT_BASE_URL).toBe("https://api.influence.tech");
    for (const baseURL of ["http://localhost:8787", "http://localhost:8787/", "http://localhost:8787/v1"]) {
      const mock = mockFetch(json(200, ME));
      await clientWith(mock, { baseURL }).me();
      expect(mock.calls[0]?.url).toBe("http://localhost:8787/v1/me");
    }
  });

  it("refuses a baseURL that is not an absolute http(s) URL", () => {
    expect(() => createInfluenceClient({ apiKey: KEY, baseURL: "api.influence.tech" })).toThrow(/Invalid baseURL/);
    expect(() => createInfluenceClient({ apiKey: KEY, baseURL: "ftp://api.influence.tech" })).toThrow(/http or https/);
    expect(() => createInfluenceClient({ apiKey: KEY, baseURL: "https://api.influence.tech/?key=1" })).toThrow(
      /query string/,
    );
  });

  it("sends custom headers but never lets them replace the key or the User-Agent", async () => {
    const mock = mockFetch(json(200, ME));
    await clientWith(mock, {
      headers: { "X-Trace-Id": "trace-42", Authorization: "Bearer ik_live_other_key", "User-Agent": "spoof/1" },
    }).me();
    const headers = mock.calls[0]?.headers;
    expect(headers?.get("x-trace-id")).toBe("trace-42");
    expect(headers?.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(headers?.get("user-agent")).toBe(USER_AGENT);
  });

  it.each([
    ["an empty key", ""],
    ["a blank key", "   "],
    ["a key of another vendor", "sk_live_51HxQ2a"],
    ["a key with the right prefix only", "ik_live_"],
    ["a key in the wrong case", "IK_LIVE_abc_def"],
    ["a key with a space", "ik_live_abc def"],
  ])("refuses %s", (_label, apiKey) => {
    expect(() => createInfluenceClient({ apiKey })).toThrow(InfluenceError);
    expect(() => createInfluenceClient({ apiKey })).toThrow(/API key/);
  });

  it.each(["ik_live_k7f3a9_9QxWm2LrTz8VbN4pHc6s", "ik_test_k7f3a9_9QxWm2LrTz8VbN4pHc6s"])("accepts %s", (apiKey) => {
    expect(() => createInfluenceClient({ apiKey })).not.toThrow();
  });

  it("refuses invalid numeric options", () => {
    expect(() => createInfluenceClient({ apiKey: KEY, maxRetries: -1 })).toThrow(/maxRetries/);
    expect(() => createInfluenceClient({ apiKey: KEY, maxRetries: 1.5 })).toThrow(/maxRetries/);
    expect(() => createInfluenceClient({ apiKey: KEY, timeout: 0 })).toThrow(/timeout/);
    expect(() => createInfluenceClient({ apiKey: KEY, pollInterval: Number.NaN })).toThrow(/pollInterval/);
  });

  it("explains a missing fetch implementation", async () => {
    const client = createInfluenceClient({ apiKey: KEY, fetch: undefined });
    const original = globalThis.fetch;
    // @ts-expect-error simulating a runtime without fetch
    globalThis.fetch = undefined;
    try {
      await expect(client.me()).rejects.toThrow(/No fetch implementation/);
    } finally {
      globalThis.fetch = original;
    }
  });
});
