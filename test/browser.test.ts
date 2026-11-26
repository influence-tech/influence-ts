import { afterEach, describe, expect, it, vi } from "vitest";
import { createInfluenceClient } from "../src/index.js";
import { KEY, ME, json, mockFetch } from "./helpers.js";

describe("browser guard", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function pretendBrowser() {
    vi.stubGlobal("window", { location: { href: "https://app.example.com/" } });
    vi.stubGlobal("document", { title: "Example" });
  }

  it("refuses to create a client in a browser, so the key is never shipped to visitors", () => {
    pretendBrowser();
    expect(() => createInfluenceClient({ apiKey: KEY })).toThrow(/Refusing to run in a browser/);
    expect(() => createInfluenceClient({ apiKey: KEY })).toThrow(/dangerouslyAllowBrowser/);
  });

  it("refuses even before looking at the key", () => {
    pretendBrowser();
    expect(() => createInfluenceClient({ apiKey: "" })).toThrow(/browser/);
  });

  it("runs in a browser when dangerouslyAllowBrowser is set", async () => {
    pretendBrowser();
    const mock = mockFetch(json(200, ME));
    const client = createInfluenceClient({ apiKey: KEY, fetch: mock.fetch, dangerouslyAllowBrowser: true });
    await expect(client.me()).resolves.toEqual(ME);
  });

  it("does not mistake a server runtime that defines only `window` for a browser", () => {
    vi.stubGlobal("window", {});
    expect(() => createInfluenceClient({ apiKey: KEY })).not.toThrow();
  });
});
