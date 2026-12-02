# @influence-tech/client

The official TypeScript client for the [Influence REST API](https://influence.tech/api). Generate images, video and audio with the models of the Influence catalogue, follow jobs to completion, download their outputs and verify the signed notifications the API sends to your server.

- Typed requests and responses that match REST v1 exactly.
- No runtime dependencies: it uses the global `fetch`, `AbortController` and `node:crypto`.
- Automatic retries with exponential backoff and jitter, honouring `Retry-After`.
- Safe job creation: every `jobs.create()` carries an idempotency key, reused across retries.
- `subscribe()` creates a job and waits for it in one call; `AbortSignal` support everywhere.
- Error classes per HTTP status, with the API's stable code and an explanation.
- ESM and CommonJS builds with type declarations. Node.js 18 or later.

## Contents

- [Install](#install)
- [Quick start](#quick-start)
- [API keys](#api-keys)
- [Configuration](#configuration)
- [Methods](#methods)
- [Errors](#errors)
- [Retries and timeouts](#retries-and-timeouts)
- [Idempotency](#idempotency)
- [Polling or notifications](#polling-or-notifications)
- [Receiving notifications](#receiving-notifications)
- [Types](#types)
- [Browsers](#browsers)
- [Examples](#examples)

## Install

```bash
npm install @influence-tech/client
```

The package works with Node.js 18, 20 and 22, and with any server runtime that has a standard `fetch`.

## Quick start

```bash
export INFLUENCE_API_KEY="ik_test_..."
```

```ts
import { influence } from "@influence-tech/client";

const [model] = await influence.models.find({ mode: "t2i" });

const job = await influence.subscribe(model.id, {
  mode: "t2i",
  input: { prompt: "A lighthouse on a cliff at dawn, soft fog" },
});

const image = await influence.assets.download(job.outputs[0].assetId, { waitForUrl: true });
console.log(`${image.byteLength} bytes, ${job.credits} credits`);
```

`influence` is a ready-made client that reads `INFLUENCE_API_KEY` on first use. `subscribe()` creates the job, polls it until it ends, and returns it completed; if the job fails, is canceled or expires, it throws a `JobFailedError`.

CommonJS works the same way:

```js
const { influence } = require("@influence-tech/client");
```

## API keys

Create keys in the Influence dashboard. Each key belongs to an org and looks like `ik_live_<prefix>_<secret>`, or `ik_test_<prefix>_<secret>` for test keys. The client refuses an empty key, or any key that does not start with `ik_live_` or `ik_test_`, before it sends a request.

A key carries scopes, and the API checks them on every call:

| Scope          | Allows                                           |
| -------------- | ------------------------------------------------ |
| `jobs:read`    | `jobs.get`, `jobs.list`, `jobs.listAll`, `jobs.wait` |
| `jobs:write`   | `jobs.create`, `jobs.cancel`, `subscribe`        |
| `models:read`  | `models.list`, `models.find`                     |
| `assets:read`  | `assets.get`, `assets.download`                  |
| `account:read` | `me`                                             |

A key never exceeds the org role of the member who created it.

The client sends the key only in the `Authorization: Bearer` header, never in the URL; the API refuses a key in the query string (`400 api_key_in_query`). Keep keys on your server and out of your repository: read them from the environment or a secret manager.

## Configuration

Use the default client with the environment, configure it once with `config()`, or create as many clients as you need with `createInfluenceClient()`.

```ts
import { config, createInfluenceClient, influence } from "@influence-tech/client";

// 1. The default client, configured once at startup.
config({ apiKey: process.env.INFLUENCE_KEY, maxRetries: 4 });
await influence.me();

// 2. A separate client, for example one per org.
const client = createInfluenceClient({
  apiKey: "ik_live_...",
  baseURL: "https://api.influence.tech", // default
  timeout: 60_000, // ms per HTTP request, default 60 s
  maxRetries: 2, // default 2
  retryBaseDelay: 500, // ms, first retry delay, doubled on each retry
  retryMaxDelay: 8_000, // ms, upper bound of one retry delay
  pollInterval: 2_000, // ms between two polls of wait(), subscribe() and download()
  maxPollTime: 600_000, // ms, default time budget of a wait (10 minutes)
  headers: { "X-Request-Source": "render-worker" },
  fetch: globalThis.fetch, // or any fetch-compatible function
});
```

| Option                    | Default                         | Meaning |
| ------------------------- | ------------------------------- | ------- |
| `apiKey`                  | `process.env.INFLUENCE_API_KEY` | The org API key. |
| `baseURL`                 | `https://api.influence.tech`    | API origin; `/v1` is added by the client. |
| `timeout`                 | `60000`                         | Time limit of one HTTP request, in ms. |
| `maxRetries`              | `2`                             | Retries of a failed request (see [Retries](#retries-and-timeouts)). |
| `retryBaseDelay`          | `500`                           | First retry delay in ms. |
| `retryMaxDelay`           | `8000`                          | Maximum computed retry delay in ms. |
| `pollInterval`            | `2000`                          | Delay between polls, in ms. |
| `maxPollTime`             | `600000`                        | Default time budget of `jobs.wait()`, `subscribe()` and `download({ waitForUrl })`. |
| `headers`                 | `{}`                            | Extra headers for API requests. They cannot replace `Authorization` or `User-Agent`. |
| `fetch`                   | global `fetch`                  | A custom fetch, for proxies or tests. |
| `dangerouslyAllowBrowser` | `false`                         | See [Browsers](#browsers). |

Every request carries `User-Agent: influence-ts/<version>`.

## Methods

All methods return promises and accept a `signal` to abort them. Ids are the UUID strings the API returns.

### `jobs.create(body, options?)`

Starts a job and holds its price in credits until it ends. Returns `{ job, replayed }`: `replayed` is `false` when the API created a new job (202), and `true` when an earlier request with the same idempotency key already created it (200).

```ts
const { job, replayed } = await client.jobs.create(
  {
    model: "3f1c2a9e-5b7d-4c8e-9a1f-2d6b8e4c7a10",
    mode: "t2v",
    input: { prompt: "A paper boat drifting down a rainy street at dusk", duration: 5 },
    webhook: "https://example.com/hooks/jobs", // optional
  },
  { idempotencyKey: "order-1234-render" }, // optional
);
console.log(job.status, job.credits); // "queued" 105
```

### `jobs.get(id)`

```ts
const job = await client.jobs.get("8d2e6f14-3c5a-4b7e-9f20-6a1d3c5e7b90");
```

### `jobs.cancel(id)`

Requests a cancel. A queued job is canceled at once and its credits are released.

```ts
const job = await client.jobs.cancel(jobId);
```

### `jobs.list({ limit, cursor, status })`

One page of jobs, newest first. `limit` is 1 to 100. Pass `nextCursor` as `cursor` to get the next page.

```ts
const page = await client.jobs.list({ limit: 50, status: "failed" });
if (page.nextCursor) {
  const next = await client.jobs.list({ limit: 50, status: "failed", cursor: page.nextCursor });
}
```

### `jobs.listAll(params?)`

An async iterator over every job; it fetches the next page only when you reach it.

```ts
let spent = 0;
for await (const job of client.jobs.listAll({ status: "completed", limit: 100 })) {
  spent += job.credits;
}
```

### `jobs.wait(id, { pollInterval, timeout, signal })`

Polls a job until it is `completed`, `failed`, `canceled` or `expired`, and returns it in that state. It does not throw for a failed job: check `job.status`. After `timeout` ms it throws an `APITimeoutError` whose `job` is the last state seen; the job itself keeps running.

```ts
const job = await client.jobs.wait(jobId, { pollInterval: 5_000, timeout: 15 * 60_000 });
if (job.status === "failed") console.error(job.error?.code, job.error?.retryable);
```

### `subscribe(model, { mode, input, webhook?, idempotencyKey?, pollInterval?, timeout?, signal? })`

`jobs.create()` then `jobs.wait()`. Returns the completed job, and throws `JobFailedError` (with `job`, `code` and `retryable`) when the job fails, is canceled or expires.

```ts
import { JobFailedError } from "@influence-tech/client";

try {
  const job = await client.subscribe(modelId, { mode: "t2i", input: { prompt: "a red fox in snow" } });
  console.log(job.outputs);
} catch (error) {
  if (error instanceof JobFailedError && error.retryable) {
    // Worth sending again, for example after a provider outage.
  }
  throw error;
}
```

### `models.list()` and `models.find({ name?, mode? })`

The enabled catalogue with each model's mode, output kind, input schema and price. `credits` is the price at the input schema defaults (1 credit = 0.01 USD), `locked` is true when the org's plan does not include the model, and `degraded` flags a model that currently runs with problems.

```ts
const { data } = await client.models.list();
const videoModels = await client.models.find({ mode: "t2v" });
const klings = await client.models.find({ name: "kling" }); // part of the name, any case
```

### `assets.get(id)` and `assets.download(id, { waitForUrl?, signal? })`

`get` returns an asset's metadata, with a short-lived signed `url` that is `null` until the file is ready. `download` fetches that URL and returns the bytes as an `ArrayBuffer`. The signed URL request carries neither your key nor your custom headers. With `waitForUrl: true`, `download` polls the asset until it has a URL (at `pollInterval`, up to `maxPollTime`); without it, a missing URL throws.

```ts
import { writeFile } from "node:fs/promises";

const asset = await client.assets.get(job.outputs[0].assetId);
const bytes = await client.assets.download(asset.id, { waitForUrl: true });
await writeFile(`out.${asset.mime.split("/")[1]}`, Buffer.from(bytes));
```

### `me()`

The calling key (name, scopes, rate limit), its org and the credit balance.

```ts
const me = await client.me();
console.log(me.key.scopes, me.balance.available, me.balance.held);
```

### `openapi()`

The OpenAPI 3.1 document of REST v1, from the public `GET /v1/openapi.json`. This request is sent without the key.

```ts
const doc = await client.openapi();
console.log(Object.keys(doc.paths));
```

## Errors

Every error extends `InfluenceError`. When the API answers with an error status, the client throws an `APIError` subclass:

| Class                      | Status | Typical codes |
| -------------------------- | ------ | ------------- |
| `BadRequestError`          | 400    | `validation_failed`, `api_key_in_query` |
| `AuthenticationError`      | 401    | `api_key_required`, `api_key_invalid` |
| `InsufficientCreditsError` | 402    | `insufficient_credits` |
| `PermissionDeniedError`    | 403    | `insufficient_scope` (see `missingScope`), `forbidden`, `org_<status>` |
| `NotFoundError`            | 404    | unknown job, asset or model |
| `ConflictError`            | 409    | `job_webhook_secret_required` |
| `UnprocessableEntityError` | 422    | `prompt_blocked`, `webhook_target_forbidden`, invalid mode or input |
| `RateLimitError`           | 429    | `rate_limited` (see `retryAfter`, in seconds) |
| `InternalServerError`      | 5xx    | |
| `APIError`                 | other  | |

An `APIError` has `status`, `code` (the API's stable machine code, or `http_<status>` when the body has none), `message`, `requestId` (quote it to support), `details` (the other fields of the error body, such as `issues`) and `headers`. For known codes the message adds what to do next; for example, `job_webhook_secret_required` explains that the org must create its job webhook secret before a job can set `webhook`.

Other errors:

- `APIConnectionError`: the request got no answer (DNS, refused or reset connection).
- `APITimeoutError`: a request exceeded `timeout`, or a wait exceeded its time budget (`error.job` holds the last state of a waited job).
- `JobFailedError`: `subscribe()` saw the job end as failed, canceled or expired.
- `WebhookVerificationError`: `webhooks.constructEvent()` refused a notification.
- An aborted call rejects with the signal's reason (an `AbortError` `DOMException` by default).

```ts
import {
  APIError,
  ConflictError,
  InsufficientCreditsError,
  PermissionDeniedError,
  RateLimitError,
} from "@influence-tech/client";

try {
  await client.jobs.create({ model, mode: "t2v", input, webhook: "https://example.com/hooks" });
} catch (error) {
  if (error instanceof InsufficientCreditsError) {
    console.error("Top up the balance first.");
  } else if (error instanceof PermissionDeniedError && error.missingScope) {
    console.error(`This key needs the ${error.missingScope} scope.`);
  } else if (error instanceof ConflictError && error.code === "job_webhook_secret_required") {
    console.error(error.message);
  } else if (error instanceof RateLimitError) {
    console.error(`Rate limited, retry in ${error.retryAfter} s.`);
  } else if (error instanceof APIError) {
    console.error(error.status, error.code, error.requestId);
  } else {
    throw error;
  }
}
```

## Retries and timeouts

The client retries a request after a network error, a timeout, a `408`, a `429` or a `5xx`, up to `maxRetries` times (default 2). Any other `4xx` is never retried: sending the same request again would fail the same way.

Retry delays grow exponentially: `retryBaseDelay * 2^n`, capped at `retryMaxDelay`, minus a random jitter of up to 25% so that many clients do not retry in lockstep. When the answer carries `Retry-After` (seconds or an HTTP date), the client waits exactly that long instead. A `Retry-After` above 60 seconds is not slept through: the `RateLimitError` (or `InternalServerError`) goes to you with `retryAfter` set, so you decide.

`timeout` (default 60 s) limits each HTTP attempt, including reading the body. Abort a call, its retries and its waits with an `AbortSignal`:

```ts
const job = await client.jobs.get(id, { signal: AbortSignal.timeout(5_000) });

const controller = new AbortController();
process.once("SIGINT", () => controller.abort());
await client.subscribe(modelId, { mode: "t2v", input, signal: controller.signal });
```

Aborting stops the client's work at once. It does not cancel the job on the server: call `jobs.cancel(id)` for that.

## Idempotency

Creating a job spends credits, so a retried `POST /v1/jobs` must never create a second job. Every `jobs.create()` and `subscribe()` sends an `Idempotency-Key` header. When you give none, the client generates one with `crypto.randomUUID()` and sends the same key on each automatic retry of that call; the API then returns the job of the first attempt instead of creating another.

Pass your own key to make the operation safe across processes, for example when a worker crashes and retries an order:

```ts
const { job, replayed } = await client.jobs.create(body, { idempotencyKey: `order-${order.id}` });
if (replayed) console.log("This order already has a job:", job.id);
```

A key has 8 to 128 characters among letters, digits and `_ . : -`; the client refuses any other key before sending the request. A replay answers `200` with the job in its current state, and `replayed` is then `true`.

## Polling or notifications

There are two ways to learn that a job ended:

- **Polling** with `jobs.wait()` or `subscribe()`: the simplest, good for scripts, CLIs and short jobs. Each poll is a `GET /v1/jobs/{id}` and counts against the key's per-minute rate limit, so keep `pollInterval` at a few seconds for video.
- **Notifications** (webhooks): the API POSTs a signed event to your HTTPS endpoint when a job completes or fails, or an asset is ready. Better for servers, long jobs and high volume. Configure an org endpoint in the dashboard, or set `webhook` on a single job.

A job that sets `webhook` is signed with the org's **job webhook secret**. If the org has not created it yet, `jobs.create()` throws a `ConflictError` with code `job_webhook_secret_required`. A webhook URL that points to a private or loopback address throws an `UnprocessableEntityError` with code `webhook_target_forbidden`.

You can combine both: create with a `webhook`, and fall back to `jobs.get()` for a job whose event you missed.

## Receiving notifications

Each notification is a `POST` with a JSON body and these headers:

| Header                | Constant                    | Value |
| --------------------- | --------------------------- | ----- |
| `Influence-Signature` | `webhooks.SIGNATURE_HEADER` | `t=<unix seconds>,v1=<hex HMAC-SHA256>` |
| `Influence-Event`     | `webhooks.EVENT_HEADER`     | the event type, such as `job.completed` |
| `Influence-Delivery`  | `webhooks.DELIVERY_HEADER`  | the delivery id |
| `User-Agent`          | `webhooks.WEBHOOK_USER_AGENT` | `Influence-Webhooks/1` |

`webhooks.HEADERS` has the same names in lower case, as `req.headers` exposes them.

The signature is the hex HMAC-SHA256, with your secret, of `<t>.<raw body>`. During a secret rotation the header carries several `v1` values, and any of them may match. Always verify the **raw** body: parsing the JSON and serialising it again changes the bytes and breaks the signature.

- `webhooks.verifySignature(secret, header, rawBody, { toleranceSeconds = 300, now })` returns `true` or `false`. It refuses a malformed header, a timestamp more than `toleranceSeconds` away from now (replay protection), and compares in constant time.
- `webhooks.constructEvent(rawBody, header, secret, options)` verifies, parses and returns the typed event, or throws `WebhookVerificationError`.

### Express

```ts
import express from "express";
import { WebhookVerificationError, webhooks } from "@influence-tech/client";

const app = express();
const secret = process.env.INFLUENCE_WEBHOOK_SECRET!;

// express.raw keeps the exact bytes: do not let express.json() parse this route first.
app.post("/hooks/influence", express.raw({ type: "application/json" }), (req, res) => {
  let event;
  try {
    event = webhooks.constructEvent(req.body, req.get(webhooks.SIGNATURE_HEADER), secret);
  } catch (error) {
    if (error instanceof WebhookVerificationError) return res.status(400).send("invalid signature");
    throw error;
  }

  res.sendStatus(204); // answer fast, then do the work

  switch (event.type) {
    case "job.completed":
      queue.add("fetch-outputs", { jobId: event.data.jobId, outputs: event.data.outputs });
      break;
    case "job.failed":
      console.warn(event.data.jobId, event.data.error?.code);
      break;
    case "asset.ready":
      console.log(event.data.assetId, event.data.mime, event.data.bytes);
      break;
  }
});
```

### Node `http`

```ts
import { createServer } from "node:http";
import { webhooks } from "@influence-tech/client";

createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const header = req.headers[webhooks.HEADERS.signature] as string | undefined;

  if (!webhooks.verifySignature(process.env.INFLUENCE_WEBHOOK_SECRET!, header, body)) {
    res.writeHead(400).end();
    return;
  }
  res.writeHead(204).end();
  const event = JSON.parse(body.toString("utf8"));
  // handle event.type ...
}).listen(3000);
```

Deliveries that do not get a `2xx` answer are retried after 10 s, 1 min, 10 min, 1 h and 6 h (6 attempts in all). The same event can therefore arrive more than once: dedupe on `event.id`, which stays the same across retries. Answer `2xx` quickly and do slow work in the background.

Event types: `job.completed`, `job.failed`, `asset.ready`, `bot.run.finished`, `agent.run.finished`, and `webhook.test` (sent only by a test send from the dashboard).

To test a receiver locally, sign a body yourself:

```ts
const body = JSON.stringify({ id: "evt_1", object: "event", type: "webhook.test", createdAt: new Date().toISOString(), data: { endpointId: "ep_1" } });
const header = webhooks.signatureHeader(secret, body); // t=<now>,v1=<hmac>
```

## Types

Every request, response and event has a type, exported from the package root:

```ts
import type {
  Job,
  JobStatus,
  JobList,
  CreateJobRequest,
  ListJobsParams,
  Model,
  Asset,
  Me,
  ApiKeyScope,
  ClientOptions,
  InfluenceClient,
  WebhookEvent,
  JobCompletedEvent,
} from "@influence-tech/client";
import { JOB_STATUSES, TERMINAL_JOB_STATUSES, isTerminalStatus } from "@influence-tech/client";

function summary(event: WebhookEvent): string {
  switch (event.type) {
    case "job.completed":
    case "job.failed":
      return `${event.data.jobId}: ${event.data.status}`; // typed as JobEventData
    case "asset.ready":
      return `${event.data.assetId}: ${event.data.mime}`;
    default:
      return event.type;
  }
}
```

Dates are ISO 8601 strings and credits are integers (1 credit = 0.01 USD). `input` is `Record<string, unknown>` because each model defines its own: read its `inputSchema` (a JSON Schema) from `models.list()`.

## Browsers

The client refuses to start in a browser, because the API key would be visible to every visitor of the page. Call the API from your server and expose only what your front end needs. If you understand the risk (an internal tool on a trusted network, a key with narrow scopes), pass `dangerouslyAllowBrowser: true`.

## Examples

The [`examples/`](https://github.com/influence-tech/influence-ts/tree/main/examples) folder has runnable scripts:

- `text-to-image.ts`: pick an image model, generate, save the file.
- `image-to-video.ts`: animate an image asset with an idempotency key and an abortable wait.
- `receiver-server.ts`: a notification receiver on `node:http` with deduplication.
- `balance-and-models.ts`: the key, the balance and a price table of the catalogue.

## License

MIT, Copyright (c) 2026 Influence Tech, LLC. See [LICENSE](LICENSE).
