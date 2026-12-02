# Changelog

All notable changes to `@influence-tech/client` are listed here. The project follows [Semantic Versioning](https://semver.org/).

## 0.3.0 (2026-12-02)

### Added

- `assets.download(id, { waitForUrl, signal })`: fetches an asset's signed URL and returns an `ArrayBuffer`. With `waitForUrl`, it polls the asset until the URL exists. The download request carries neither the API key nor custom headers.
- Richer errors: one class per status (`BadRequestError`, `AuthenticationError`, `InsufficientCreditsError`, `PermissionDeniedError`, `NotFoundError`, `ConflictError`, `UnprocessableEntityError`, `RateLimitError`, `InternalServerError`). Every `APIError` carries `status`, `code`, `message`, `requestId`, `details` and `headers`. `PermissionDeniedError` has `missingScope` for `insufficient_scope`, and `RateLimitError` has `retryAfter` in seconds.
- 409 and 422 explanations: `job_webhook_secret_required` explains that the org must create its job webhook secret first, and `prompt_blocked`, `webhook_target_forbidden` and input errors explain what to change.
- `openapi()`: the OpenAPI 3.1 document of REST v1, from the public `GET /v1/openapi.json`, fetched without the key.
- `examples/`: text to image, image to video, a notification receiver, and the balance with a model price table.
- The full reference in the README: every method with an example, errors, retries, idempotency, polling versus notifications, receivers and types.

## 0.2.0 (2026-11-29)

### Added

- `subscribe(model, { mode, input, webhook, idempotencyKey, pollInterval, timeout, signal })`: creates a job, waits for it, returns it completed or throws `JobFailedError`.
- Idempotency: `jobs.create()` sends an `Idempotency-Key` (a random UUID unless you give one) and reuses it across retries; the result tells a replay (`replayed: true`, 200) from a new job (202).
- `jobs.listAll(params)`: an async iterator over every job, following `nextCursor`.
- Abort: every method accepts an `AbortSignal`, which also stops retries and waits.
- Notifications: the `webhooks` export with `verifySignature()`, `constructEvent()`, typed events and the header name constants.
- `config(options)` and the default `influence` client, which reads `INFLUENCE_API_KEY`.
- The browser guard: the client refuses to run in a browser unless `dangerouslyAllowBrowser` is set.
- CI on Node.js 18, 20 and 22.
- Dual build: ESM and CommonJS with type declarations, and an `exports` map.

## 0.1.0 (2026-11-22)

### Added

- `createInfluenceClient(options)`: the client, with Bearer authentication, a key format check and `User-Agent: influence-ts/<version>`.
- `jobs.create()`, `jobs.get()`, `jobs.cancel()` and `jobs.list()`.
- `models.list()` and `models.find()`.
- `assets.get()`.
- `me()`: the key, the org and the credit balance.
- Retries of network errors, timeouts, 408, 429 and 5xx, with exponential backoff, jitter and `Retry-After`.
- `jobs.wait(id)`: polls a job until it is completed, failed, canceled or expired.
