# @influence-tech/client

The official TypeScript client for the [Influence REST API](https://influence.tech/api). Generate images, video and audio with the models of the Influence catalogue, follow jobs to completion and read their outputs.

- Typed requests and responses that match REST v1 exactly.
- No runtime dependencies: it uses the global `fetch` and `AbortController`.
- Automatic retries with exponential backoff and jitter, honouring `Retry-After`.
- Error classes per HTTP status, with the API's stable code and an explanation.
- Node.js 18 or later.

## Install

```bash
npm install @influence-tech/client
```

The package works with Node.js 18 or later, and with any server runtime that has a standard `fetch`.

## Quick start

```bash
export INFLUENCE_API_KEY="ik_test_..."
```

```ts
import { createInfluenceClient } from "@influence-tech/client";

const client = createInfluenceClient({ apiKey: process.env.INFLUENCE_API_KEY });

const [model] = await client.models.find({ mode: "t2i" });

const created = await client.jobs.create({
  model: model.id,
  mode: "t2i",
  input: { prompt: "A lighthouse on a cliff at dawn, soft fog" },
});

const job = await client.jobs.wait(created.id);
if (job.status === "completed") {
  const asset = await client.assets.get(job.outputs[0].assetId);
  console.log(asset.url, `${job.credits} credits`);
}
```

`jobs.wait()` polls the job until it is `completed`, `failed`, `canceled` or `expired`, and returns it in that state: check `job.status`. An asset's `url` is a short-lived signed URL, `null` until the file is ready.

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

## License

MIT, Copyright (c) 2026 Influence Tech, LLC. See [LICENSE](LICENSE).
