import { createHmac, timingSafeEqual } from "node:crypto";
import { InfluenceError } from "./errors.js";
import type { JobError, JobOutput, JobStatus } from "./types.js";

/** Header carrying `t=<unix seconds>,v1=<hex hmac-sha256>` (several v1 values during a secret rotation). */
export const SIGNATURE_HEADER = "Influence-Signature";
/** Header carrying the event type, such as `job.completed`. */
export const EVENT_HEADER = "Influence-Event";
/** Header carrying the delivery id; it changes on every retry of the same event. */
export const DELIVERY_HEADER = "Influence-Delivery";
/** User-Agent of the API's notification sender. */
export const WEBHOOK_USER_AGENT = "Influence-Webhooks/1";
/** Default maximum age, in seconds, of a signed notification. */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

/** Lower-case header names, as Node's `req.headers` and most frameworks expose them. */
export const HEADERS = {
  signature: "influence-signature",
  event: "influence-event",
  delivery: "influence-delivery",
} as const;

/** Every event type the API sends. `webhook.test` only comes from a test send. */
export const EVENT_TYPES = [
  "job.completed",
  "job.failed",
  "asset.ready",
  "bot.run.finished",
  "agent.run.finished",
  "webhook.test",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** Data of `job.completed` and `job.failed`. */
export interface JobEventData {
  jobId: string;
  status: JobStatus;
  modelId: string;
  credits: number;
  outputs: JobOutput[];
  error: JobError | null;
  completedAt: string | null;
}

/** Data of `asset.ready`. */
export interface AssetReadyEventData {
  assetId: string;
  kind: string;
  source: string;
  mime: string;
  bytes: number;
  jobId: string | null;
}

/** Data of `webhook.test`. */
export interface WebhookTestEventData {
  endpointId: string;
}

interface EventBase<TType extends EventType, TData> {
  /** Event id: the same across delivery retries, so dedupe on it. */
  id: string;
  object: "event";
  type: TType;
  createdAt: string;
  data: TData;
}

export type JobCompletedEvent = EventBase<"job.completed", JobEventData>;
export type JobFailedEvent = EventBase<"job.failed", JobEventData>;
export type AssetReadyEvent = EventBase<"asset.ready", AssetReadyEventData>;
/** The API does not specify this payload yet. */
export type BotRunFinishedEvent = EventBase<"bot.run.finished", Record<string, unknown>>;
/** The API does not specify this payload yet. */
export type AgentRunFinishedEvent = EventBase<"agent.run.finished", Record<string, unknown>>;
export type WebhookTestEvent = EventBase<"webhook.test", WebhookTestEventData>;

/** Every notification body, discriminated on `type`. */
export type WebhookEvent =
  | JobCompletedEvent
  | JobFailedEvent
  | AssetReadyEvent
  | BotRunFinishedEvent
  | AgentRunFinishedEvent
  | WebhookTestEvent;

/** A raw body exactly as received: never a re-serialised object. */
export type RawBody = string | Uint8Array;

export interface VerifyOptions {
  /** Maximum distance between the signature timestamp and now, in seconds. Default 300. */
  toleranceSeconds?: number;
  /** Clock to check against. Default `new Date()`. */
  now?: Date;
}

/** The signature, timestamp or body of a notification is not valid. */
export class WebhookVerificationError extends InfluenceError {
  override name = "WebhookVerificationError";
}

function bodyBytes(rawBody: RawBody): Buffer {
  return typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : Buffer.from(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength);
}

/** Hex HMAC-SHA256 of `<timestamp>.<rawBody>`: the `v1` value of a signature header. */
export function computeSignature(secret: string, timestamp: number, rawBody: RawBody): string {
  return createHmac("sha256", secret).update(`${timestamp}.`).update(bodyBytes(rawBody)).digest("hex");
}

/** Builds an `Influence-Signature` header value, for tests and local receivers. */
export function signatureHeader(secret: string, rawBody: RawBody, timestamp = Math.floor(Date.now() / 1000)): string {
  return `t=${timestamp},v1=${computeSignature(secret, timestamp, rawBody)}`;
}

/**
 * Checks an `Influence-Signature` header against the raw body. Any of several v1 values may match
 * (secret rotation), the timestamp must be within `toleranceSeconds` of now, and the comparison is
 * constant-time. Returns false for a missing or malformed header.
 */
export function verifySignature(
  secret: string,
  header: string | null | undefined,
  rawBody: RawBody,
  { toleranceSeconds = SIGNATURE_TOLERANCE_SECONDS, now = new Date() }: VerifyOptions = {},
): boolean {
  if (typeof header !== "string" || header === "" || secret === "") return false;
  let timestamp: number | undefined;
  const candidates: string[] = [];
  for (const part of header.split(",")) {
    const [key, value = ""] = part.trim().split("=", 2);
    if (key === "t" && /^\d{1,12}$/.test(value)) timestamp = Number(value);
    else if (key === "v1" && /^[0-9a-f]{64}$/.test(value)) candidates.push(value);
  }
  if (timestamp === undefined || candidates.length === 0) return false;
  if (Math.abs(Math.floor(now.getTime() / 1000) - timestamp) > toleranceSeconds) return false;
  const expected = Buffer.from(computeSignature(secret, timestamp, rawBody), "hex");
  let matched = false;
  for (const candidate of candidates) {
    // Compare every candidate so the time spent does not reveal which one matched.
    if (timingSafeEqual(Buffer.from(candidate, "hex"), expected)) matched = true;
  }
  return matched;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Verifies a notification and parses its body into a typed event.
 * Throws {@link WebhookVerificationError} when the signature is missing, invalid or too old, or
 * when the body is not an event.
 */
export function constructEvent(
  rawBody: RawBody,
  header: string | null | undefined,
  secret: string,
  options: VerifyOptions = {},
): WebhookEvent {
  if (typeof rawBody !== "string" && !(rawBody instanceof Uint8Array)) {
    throw new WebhookVerificationError(
      "constructEvent needs the raw request body (string or Buffer), not a parsed object: the signature covers the exact bytes.",
    );
  }
  if (secret === "") throw new WebhookVerificationError("The webhook secret is empty.");
  if (typeof header !== "string" || header.trim() === "") {
    throw new WebhookVerificationError(`Missing ${SIGNATURE_HEADER} header.`);
  }
  if (!verifySignature(secret, header, rawBody, options)) {
    throw new WebhookVerificationError(
      `Invalid ${SIGNATURE_HEADER}: the signature does not match the body, or its timestamp is outside the tolerance.`,
    );
  }
  let event: unknown;
  try {
    event = JSON.parse(typeof rawBody === "string" ? rawBody : bodyBytes(rawBody).toString("utf8"));
  } catch (error) {
    throw new WebhookVerificationError("The notification body is not valid JSON.", { cause: error });
  }
  if (
    !isRecord(event) ||
    event.object !== "event" ||
    typeof event.id !== "string" ||
    typeof event.type !== "string" ||
    !isRecord(event.data)
  ) {
    throw new WebhookVerificationError("The notification body is not an Influence event.");
  }
  return event as unknown as WebhookEvent;
}
