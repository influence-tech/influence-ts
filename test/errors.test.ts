import { describe, expect, it } from "vitest";
import {
  APIError,
  AuthenticationError,
  BadRequestError,
  ConflictError,
  InfluenceError,
  InsufficientCreditsError,
  InternalServerError,
  NotFoundError,
  PermissionDeniedError,
  RateLimitError,
  UnprocessableEntityError,
} from "../src/index.js";
import { JOB_ID, MODEL_ID, REQUEST_ID, clientWith, errorBody, json, mockFetch } from "./helpers.js";

const createBody = { model: MODEL_ID, mode: "t2v", input: { prompt: "A paper boat" }, webhook: "https://example.com/hooks" };

async function failWith(response: Response, run: "create" | "get" | "me" | "assets" = "get"): Promise<APIError> {
  const client = clientWith(mockFetch(response));
  const call =
    run === "create"
      ? client.jobs.create(createBody)
      : run === "me"
        ? client.me()
        : run === "assets"
          ? client.assets.get(JOB_ID)
          : client.jobs.get(JOB_ID);
  const error = await call.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(APIError);
  expect(error).toBeInstanceOf(InfluenceError);
  expect(error).toBeInstanceOf(Error);
  return error as APIError;
}

describe("error classes by status", () => {
  it("400 validation_failed -> BadRequestError with the issues in details", async () => {
    const issues = [{ path: ["input", "duration"], message: "Expected integer, received string" }];
    const error = await failWith(json(400, errorBody("validation_failed", "Invalid request body", { issues })), "create");
    expect(error).toBeInstanceOf(BadRequestError);
    expect(error).toMatchObject({ status: 400, code: "validation_failed", requestId: REQUEST_ID, name: "BadRequestError" });
    expect(error.details).toEqual({ issues });
    expect(error.message).toMatch(/^400 validation_failed: Invalid request body/);
  });

  it("400 api_key_in_query -> BadRequestError that explains the header", async () => {
    const error = await failWith(json(400, errorBody("api_key_in_query", "API keys are not accepted in the query string")));
    expect(error).toBeInstanceOf(BadRequestError);
    expect(error.message).toMatch(/Authorization header/);
  });

  it("401 api_key_required -> AuthenticationError, with the WWW-Authenticate header kept", async () => {
    const error = await failWith(
      json(401, errorBody("api_key_required", "An API key is required"), { "www-authenticate": 'Bearer realm="influence"' }),
    );
    expect(error).toBeInstanceOf(AuthenticationError);
    expect(error.code).toBe("api_key_required");
    expect(error.headers.get("www-authenticate")).toBe('Bearer realm="influence"');
  });

  it("401 api_key_invalid -> AuthenticationError", async () => {
    const error = await failWith(json(401, errorBody("api_key_invalid", "Invalid or revoked API key")));
    expect(error).toBeInstanceOf(AuthenticationError);
    expect(error.message).toMatch(/revoked/);
  });

  it("402 insufficient_credits -> InsufficientCreditsError", async () => {
    const error = await failWith(
      json(402, errorBody("insufficient_credits", "Not enough credits", { details: { needed: 105, available: 40 } })),
      "create",
    );
    expect(error).toBeInstanceOf(InsufficientCreditsError);
    expect(error.details).toEqual({ details: { needed: 105, available: 40 } });
    expect(error.message).toMatch(/Top up/);
  });

  it("403 insufficient_scope -> PermissionDeniedError with the missing scope", async () => {
    const error = await failWith(
      json(403, errorBody("insufficient_scope", "This key lacks a scope", { scope: "jobs:write" })),
      "create",
    );
    expect(error).toBeInstanceOf(PermissionDeniedError);
    expect((error as PermissionDeniedError).missingScope).toBe("jobs:write");
    expect(error.message).toMatch(/"jobs:write"/);
  });

  it("403 insufficient_scope without a scope field -> missingScope from the operation", async () => {
    const error = await failWith(json(403, errorBody("insufficient_scope", "This key lacks a scope")), "assets");
    expect((error as PermissionDeniedError).missingScope).toBe("assets:read");
  });

  it("403 forbidden and org_suspended -> PermissionDeniedError without missingScope", async () => {
    const role = await failWith(json(403, errorBody("forbidden", "Your org role does not allow this")), "me");
    expect(role).toBeInstanceOf(PermissionDeniedError);
    expect((role as PermissionDeniedError).missingScope).toBeUndefined();
    expect(role.message).toMatch(/org role/);
    const org = await failWith(json(403, errorBody("org_suspended", "The org is suspended")));
    expect(org).toBeInstanceOf(PermissionDeniedError);
    expect(org.message).toMatch(/org is suspended/);
  });

  it("404 -> NotFoundError", async () => {
    const error = await failWith(json(404, errorBody("not_found", "Job not found")));
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error.status).toBe(404);
  });

  it("409 job_webhook_secret_required -> ConflictError that explains the job webhook secret", async () => {
    const error = await failWith(
      json(409, errorBody("job_webhook_secret_required", "The org has no job webhook secret")),
      "create",
    );
    expect(error).toBeInstanceOf(ConflictError);
    expect(error.code).toBe("job_webhook_secret_required");
    expect(error.message).toMatch(/Create the org's job webhook secret first/);
  });

  it("422 prompt_blocked and webhook_target_forbidden -> UnprocessableEntityError with an explanation", async () => {
    const blocked = await failWith(json(422, errorBody("prompt_blocked", "The prompt was blocked by moderation")), "create");
    expect(blocked).toBeInstanceOf(UnprocessableEntityError);
    expect(blocked.message).toMatch(/Moderation blocked/);
    const target = await failWith(json(422, errorBody("webhook_target_forbidden", "Webhook target is not allowed")), "create");
    expect(target).toBeInstanceOf(UnprocessableEntityError);
    expect(target.message).toMatch(/private or loopback/);
    const mode = await failWith(json(422, errorBody("mode_mismatch", "The model has no mode t2v")), "create");
    expect(mode.message).toMatch(/inputSchema/);
  });

  it("429 rate_limited -> RateLimitError with retryAfter from the header", async () => {
    const error = await failWith(
      json(429, errorBody("rate_limited", "Rate limit reached", { retryAfterSeconds: 12 }), { "retry-after": "17" }),
    );
    expect(error).toBeInstanceOf(RateLimitError);
    expect((error as RateLimitError).retryAfter).toBe(17);
    expect(error.details).toEqual({ retryAfterSeconds: 12 });
  });

  it("429 without Retry-After falls back to retryAfterSeconds of the body", async () => {
    const error = await failWith(json(429, errorBody("rate_limited", "Rate limit reached", { retryAfterSeconds: 12 })));
    expect((error as RateLimitError).retryAfter).toBe(12);
  });

  it.each([500, 502, 503, 504])("%i -> InternalServerError", async (status) => {
    const error = await failWith(json(status, errorBody("internal_error", "Something went wrong")));
    expect(error).toBeInstanceOf(InternalServerError);
    expect(error.status).toBe(status);
  });

  it("another 4xx -> plain APIError", async () => {
    const error = await failWith(json(405, errorBody("method_not_allowed", "Method not allowed")));
    expect(error.constructor).toBe(APIError);
    expect(error.code).toBe("method_not_allowed");
  });

  it("a body that is not JSON -> http_<status> code and the text as message", async () => {
    const error = await failWith(new Response("upstream connect error", { status: 503 }));
    expect(error).toBeInstanceOf(InternalServerError);
    expect(error.code).toBe("http_503");
    expect(error.message).toBe("503 http_503: upstream connect error");
    expect(error.requestId).toBeUndefined();
  });

  it("an empty body -> http_<status> code", async () => {
    const error = await failWith(new Response(null, { status: 404 }));
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error.code).toBe("http_404");
  });
});
