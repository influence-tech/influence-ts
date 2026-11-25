import { describe, expect, it, vi } from "vitest";
import { WebhookVerificationError, webhooks, type WebhookEvent } from "../src/index.js";
import { VECTOR, VECTOR_HEADER, VECTOR_NOW } from "./vector.js";

const compared = vi.hoisted(() => ({ count: 0 }));

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return {
    ...actual,
    timingSafeEqual: (a: NodeJS.ArrayBufferView, b: NodeJS.ArrayBufferView) => {
      compared.count += 1;
      return actual.timingSafeEqual(a, b);
    },
  };
});

const { verifySignature, constructEvent, computeSignature, signatureHeader } = webhooks;
const at = { now: VECTOR_NOW };
const later = (seconds: number) => ({ now: new Date((VECTOR.timestamp + seconds) * 1000) });

describe("verifySignature: the fixed vector", () => {
  it("computes the same v1 as openssl", () => {
    expect(Buffer.byteLength(VECTOR.body)).toBe(VECTOR.bodyBytes);
    expect(computeSignature(VECTOR.secret, VECTOR.timestamp, VECTOR.body)).toBe(VECTOR.v1);
    expect(computeSignature(VECTOR.oldSecret, VECTOR.timestamp, VECTOR.body)).toBe(VECTOR.v1OldSecret);
  });

  it("accepts the valid vector, as a string or as bytes", () => {
    expect(verifySignature(VECTOR.secret, VECTOR_HEADER, VECTOR.body, at)).toBe(true);
    expect(verifySignature(VECTOR.secret, VECTOR_HEADER, Buffer.from(VECTOR.body), at)).toBe(true);
    expect(verifySignature(VECTOR.secret, VECTOR_HEADER, new TextEncoder().encode(VECTOR.body), at)).toBe(true);
  });

  it("refuses a changed body", () => {
    expect(verifySignature(VECTOR.secret, VECTOR_HEADER, VECTOR.body.replace('"credits":105', '"credits":1'), at)).toBe(false);
    expect(verifySignature(VECTOR.secret, VECTOR_HEADER, `${VECTOR.body}\n`, at)).toBe(false);
    expect(verifySignature(VECTOR.secret, VECTOR_HEADER, JSON.stringify(JSON.parse(VECTOR.body), null, 2), at)).toBe(false);
  });

  it("refuses the wrong secret", () => {
    expect(verifySignature("another_secret_value", VECTOR_HEADER, VECTOR.body, at)).toBe(false);
    expect(verifySignature("", VECTOR_HEADER, VECTOR.body, at)).toBe(false);
  });

  it("refuses an old timestamp, and a timestamp too far in the future", () => {
    expect(verifySignature(VECTOR.secret, VECTOR_HEADER, VECTOR.body, later(300))).toBe(true);
    expect(verifySignature(VECTOR.secret, VECTOR_HEADER, VECTOR.body, later(301))).toBe(false);
    expect(verifySignature(VECTOR.secret, VECTOR_HEADER, VECTOR.body, later(-300))).toBe(true);
    expect(verifySignature(VECTOR.secret, VECTOR_HEADER, VECTOR.body, later(-301))).toBe(false);
    expect(verifySignature(VECTOR.secret, VECTOR_HEADER, VECTOR.body, later(86_400))).toBe(false);
  });

  it("honours toleranceSeconds", () => {
    expect(verifySignature(VECTOR.secret, VECTOR_HEADER, VECTOR.body, { ...later(400), toleranceSeconds: 600 })).toBe(true);
    expect(verifySignature(VECTOR.secret, VECTOR_HEADER, VECTOR.body, { ...later(61), toleranceSeconds: 60 })).toBe(false);
  });

  it("checks against the current clock by default", () => {
    vi.useFakeTimers({ now: VECTOR_NOW });
    try {
      expect(verifySignature(VECTOR.secret, VECTOR_HEADER, VECTOR.body)).toBe(true);
      vi.setSystemTime(new Date(VECTOR_NOW.getTime() + 301_000));
      expect(verifySignature(VECTOR.secret, VECTOR_HEADER, VECTOR.body)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("verifySignature: several v1 values (secret rotation)", () => {
  const rotation = `t=${VECTOR.timestamp},v1=${VECTOR.v1OldSecret},v1=${VECTOR.v1}`;

  it("accepts any matching v1, in any position", () => {
    expect(verifySignature(VECTOR.secret, rotation, VECTOR.body, at)).toBe(true);
    expect(verifySignature(VECTOR.oldSecret, rotation, VECTOR.body, at)).toBe(true);
    expect(verifySignature(VECTOR.secret, `v1=${VECTOR.v1},t=${VECTOR.timestamp},v1=${VECTOR.v1OldSecret}`, VECTOR.body, at)).toBe(true);
  });

  it("refuses when no v1 matches", () => {
    expect(verifySignature("third_secret_value", rotation, VECTOR.body, at)).toBe(false);
  });

  it("compares every candidate with a constant-time comparison", () => {
    compared.count = 0;
    expect(verifySignature(VECTOR.secret, `t=${VECTOR.timestamp},v1=${VECTOR.v1},v1=${VECTOR.v1OldSecret}`, VECTOR.body, at)).toBe(true);
    expect(compared.count).toBe(2);
  });

  it("ignores unknown schemes next to a valid v1", () => {
    expect(verifySignature(VECTOR.secret, `t=${VECTOR.timestamp},v0=deadbeef,v2=${"0".repeat(64)},v1=${VECTOR.v1}`, VECTOR.body, at)).toBe(true);
  });
});

describe("verifySignature: malformed headers", () => {
  it.each([
    ["empty", ""],
    ["only spaces", "   "],
    ["no timestamp", `v1=${VECTOR.v1}`],
    ["no v1", `t=${VECTOR.timestamp}`],
    ["a v0 signature only", `t=${VECTOR.timestamp},v0=${VECTOR.v1}`],
    ["a timestamp that is not a number", `t=yesterday,v1=${VECTOR.v1}`],
    ["a negative timestamp", `t=-${VECTOR.timestamp},v1=${VECTOR.v1}`],
    ["a 13-digit timestamp", `t=${VECTOR.timestamp}000,v1=${VECTOR.v1}`],
    ["a timestamp in ms with a decimal point", `t=${VECTOR.timestamp}.5,v1=${VECTOR.v1}`],
    ["upper-case hex", `t=${VECTOR.timestamp},v1=${VECTOR.v1.toUpperCase()}`],
    ["a truncated v1", `t=${VECTOR.timestamp},v1=${VECTOR.v1.slice(0, 63)}`],
    ["a v1 too long", `t=${VECTOR.timestamp},v1=${VECTOR.v1}0`],
    ["a non-hex v1", `t=${VECTOR.timestamp},v1=${"z".repeat(64)}`],
    ["semicolons instead of commas", `t=${VECTOR.timestamp};v1=${VECTOR.v1}`],
    ["a Stripe-style header", `t=${VECTOR.timestamp},s1=${VECTOR.v1}`],
    ["garbage", "not a signature at all"],
  ])("returns false for %s", (_label, header) => {
    expect(verifySignature(VECTOR.secret, header, VECTOR.body, at)).toBe(false);
  });

  it("returns false for a missing header", () => {
    expect(verifySignature(VECTOR.secret, undefined, VECTOR.body, at)).toBe(false);
    expect(verifySignature(VECTOR.secret, null, VECTOR.body, at)).toBe(false);
  });

  it("tolerates spaces around the parts", () => {
    expect(verifySignature(VECTOR.secret, ` t=${VECTOR.timestamp} , v1=${VECTOR.v1} `, VECTOR.body, at)).toBe(true);
  });
});

describe("constructEvent", () => {
  it("returns the typed event of a valid notification", () => {
    const event: WebhookEvent = constructEvent(VECTOR.body, VECTOR_HEADER, VECTOR.secret, at);
    expect(event.type).toBe("job.completed");
    if (event.type !== "job.completed") throw new Error("narrowing failed");
    expect(event.data.credits).toBe(105);
    expect(event.data.outputs[0]?.kind).toBe("video");
    expect(event.id).toBe("5b1e8c2a-7d3f-4a6b-9c0e-1f2a3b4c5d6e");
  });

  it("accepts a Buffer body", () => {
    expect(constructEvent(Buffer.from(VECTOR.body), VECTOR_HEADER, VECTOR.secret, at).type).toBe("job.completed");
  });

  it("parses every event type with a fresh signature", () => {
    const now = new Date("2026-12-02T09:30:00.000Z");
    const t = Math.floor(now.getTime() / 1000);
    const events = [
      { type: "job.failed", data: { jobId: "j", status: "failed", modelId: "m", credits: 0, outputs: [], error: { code: "provider_error", retryable: true }, completedAt: null } },
      { type: "asset.ready", data: { assetId: "a", kind: "image", source: "job", mime: "image/png", bytes: 1024, jobId: null } },
      { type: "webhook.test", data: { endpointId: "e" } },
      { type: "bot.run.finished", data: { runId: "r" } },
      { type: "agent.run.finished", data: {} },
    ];
    for (const e of events) {
      const raw = JSON.stringify({ id: "evt-1", object: "event", createdAt: now.toISOString(), ...e });
      const header = signatureHeader("whsec_live_rotation_b", raw, t);
      expect(constructEvent(raw, header, "whsec_live_rotation_b", { now }).type).toBe(e.type);
    }
  });

  it("throws WebhookVerificationError for a bad signature, an old timestamp or a missing header", () => {
    expect(() => constructEvent(VECTOR.body, VECTOR_HEADER, "wrong_secret_value", at)).toThrow(WebhookVerificationError);
    expect(() => constructEvent(VECTOR.body, VECTOR_HEADER, VECTOR.secret, later(301))).toThrow(/outside the tolerance/);
    expect(() => constructEvent(VECTOR.body, undefined, VECTOR.secret, at)).toThrow(/Missing Influence-Signature/);
    expect(() => constructEvent(VECTOR.body, "t=1,v1=00", VECTOR.secret, at)).toThrow(WebhookVerificationError);
  });

  it("refuses a parsed object instead of the raw body", () => {
    const parsed = JSON.parse(VECTOR.body) as unknown as string;
    expect(() => constructEvent(parsed, VECTOR_HEADER, VECTOR.secret, at)).toThrow(/raw request body/);
  });

  it("refuses an empty secret", () => {
    expect(() => constructEvent(VECTOR.body, VECTOR_HEADER, "", at)).toThrow(/secret is empty/);
  });

  it("refuses a correctly signed body that is not JSON or not an event", () => {
    const now = VECTOR_NOW;
    for (const raw of ["not json", '{"hello":"world"}', "[]", '{"id":"x","object":"event","type":"job.completed"}']) {
      const header = signatureHeader(VECTOR.secret, raw, VECTOR.timestamp);
      const error = (() => {
        try {
          constructEvent(raw, header, VECTOR.secret, { now });
        } catch (e) {
          return e;
        }
        return undefined;
      })();
      expect(error).toBeInstanceOf(WebhookVerificationError);
    }
  });
});

describe("header constants", () => {
  it("exports the header names", () => {
    expect(webhooks.SIGNATURE_HEADER).toBe("Influence-Signature");
    expect(webhooks.EVENT_HEADER).toBe("Influence-Event");
    expect(webhooks.DELIVERY_HEADER).toBe("Influence-Delivery");
    expect(webhooks.WEBHOOK_USER_AGENT).toBe("Influence-Webhooks/1");
    expect(webhooks.HEADERS).toEqual({
      signature: "influence-signature",
      event: "influence-event",
      delivery: "influence-delivery",
    });
    expect(webhooks.SIGNATURE_TOLERANCE_SECONDS).toBe(300);
    expect(webhooks.EVENT_TYPES).toEqual([
      "job.completed",
      "job.failed",
      "asset.ready",
      "bot.run.finished",
      "agent.run.finished",
      "webhook.test",
    ]);
  });

  it("signatureHeader produces a header verifySignature accepts", () => {
    expect(signatureHeader(VECTOR.secret, VECTOR.body, VECTOR.timestamp)).toBe(VECTOR_HEADER);
  });
});
