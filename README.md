# @influence-tech/client

The official TypeScript client for the [Influence REST API](https://influence.tech/api). Generate images, video and audio with the models of the Influence catalogue, follow jobs to completion, download their outputs and verify the signed notifications the API sends to your server.

- Typed requests and responses that match REST v1 exactly.
- No runtime dependencies: it uses the global `fetch`, `AbortController` and `node:crypto`.
- Automatic retries with exponential backoff and jitter, honouring `Retry-After`.
- Safe job creation: every `jobs.create()` carries an idempotency key, reused across retries.
- `subscribe()` creates a job and waits for it in one call; `AbortSignal` support everywhere.
- Error classes per HTTP status, with the API's stable code and an explanation.
- ESM and CommonJS builds with type declarations. Node.js 18 or later.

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

| Scope          | Allows                               |
| -------------- | ------------------------------------ |
| `jobs:read`    | `jobs.get`, `jobs.list`, `jobs.wait` |
| `jobs:write`   | `jobs.create`, `jobs.cancel`         |
| `models:read`  | `models.list`, `models.find`         |
| `assets:read`  | `assets.get`                         |
| `account:read` | `me`                                 |

A key never exceeds the org role of the member who created it.

The client sends the key only in the `Authorization: Bearer` header, never in the URL; the API refuses a key in the query string (`400 api_key_in_query`). Keep keys on your server and out of your repository: read them from the environment or a secret manager.

`me()` tells you which key you are using, its scopes and the org's credit balance:

```ts
const me = await client.me();
console.log(me.key.name, me.key.scopes, me.balance.available);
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

## Examples

The [`examples/`](https://github.com/influence-tech/influence-ts/tree/main/examples) folder has runnable scripts:

- `text-to-image.ts`: pick an image model, generate, save the file.
- `image-to-video.ts`: animate an image asset with an idempotency key and an abortable wait.
- `receiver-server.ts`: a notification receiver on `node:http` with deduplication.
- `balance-and-models.ts`: the key, the balance and a price table of the catalogue.

## License

MIT, Copyright (c) 2026 Influence Tech, LLC. See [LICENSE](LICENSE).
