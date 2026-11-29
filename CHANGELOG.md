# Changelog

All notable changes to `@influence-tech/client` are listed here. The project follows [Semantic Versioning](https://semver.org/).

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
