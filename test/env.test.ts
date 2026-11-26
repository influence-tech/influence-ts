import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KEY, ME, json, mockFetch, model } from "./helpers.js";

type Index = typeof import("../src/index.js");

/** A fresh copy of the module, so the default client's state does not leak between tests. */
async function freshModule(): Promise<Index> {
  vi.resetModules();
  return import("../src/index.js");
}

describe("default client", () => {
  beforeEach(() => {
    vi.stubEnv("INFLUENCE_API_KEY", undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("reads INFLUENCE_API_KEY and uses the global fetch", async () => {
    vi.stubEnv("INFLUENCE_API_KEY", KEY);
    const mock = mockFetch(json(200, ME));
    vi.stubGlobal("fetch", mock.fetch);
    const { influence } = await freshModule();
    await expect(influence.me()).resolves.toEqual(ME);
    expect(mock.calls[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
  });

  it("explains a missing INFLUENCE_API_KEY on first use, not at import", async () => {
    const { influence } = await freshModule();
    expect(() => influence.jobs).toThrow(/INFLUENCE_API_KEY/);
    await expect(influence.me()).rejects.toThrow(/Missing API key/);
  });

  it("refuses a malformed INFLUENCE_API_KEY", async () => {
    vi.stubEnv("INFLUENCE_API_KEY", "not-a-key");
    const { influence } = await freshModule();
    expect(() => influence.models).toThrow(/ik_live_/);
  });

  it("picks up a key set after import", async () => {
    const { influence } = await freshModule();
    vi.stubEnv("INFLUENCE_API_KEY", KEY);
    const mock = mockFetch(json(200, { object: "list", data: [model()] }));
    vi.stubGlobal("fetch", mock.fetch);
    await expect(influence.models.list()).resolves.toEqual({ object: "list", data: [model()] });
  });

  it("uses the options of config() instead of the environment", async () => {
    vi.stubEnv("INFLUENCE_API_KEY", "ik_live_env_should_not_be_used");
    const mock = mockFetch(json(200, ME));
    const { influence, config } = await freshModule();
    config({ apiKey: KEY, fetch: mock.fetch, baseURL: "https://staging.influence.tech" });
    await influence.me();
    expect(mock.calls[0]?.url).toBe("https://staging.influence.tech/v1/me");
    expect(mock.calls[0]?.headers.get("authorization")).toBe(`Bearer ${KEY}`);
  });

  it("makes config() throw at once on an invalid key", async () => {
    const { config } = await freshModule();
    expect(() => config({ apiKey: "" })).toThrow(/empty/);
  });
});
