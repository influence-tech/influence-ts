// Notification receiver on node:http, without a framework.
// It verifies the signature on the raw body, answers 2xx fast, and ignores redelivered events.
// Run: INFLUENCE_WEBHOOK_SECRET=... PORT=3000 node --experimental-strip-types examples/receiver-server.ts
import { createServer, type IncomingMessage } from "node:http";
import { WebhookVerificationError, webhooks, type WebhookEvent } from "@influence-tech/client";

const secret = process.env.INFLUENCE_WEBHOOK_SECRET;
if (!secret) throw new Error("Set INFLUENCE_WEBHOOK_SECRET to the org's (or the job's) webhook secret.");
const port = Number(process.env.PORT ?? 3000);

// Event ids already handled. Use a database or Redis in production: deliveries are retried.
const seen = new Set<string>();

async function rawBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function handle(event: WebhookEvent): void {
  switch (event.type) {
    case "job.completed":
      console.log(`job ${event.data.jobId} completed, outputs: ${event.data.outputs.map((o) => o.assetId).join(", ")}`);
      break;
    case "job.failed":
      console.log(`job ${event.data.jobId} failed: ${event.data.error?.code ?? "unknown"}`);
      break;
    case "asset.ready":
      console.log(`asset ${event.data.assetId} ready (${event.data.mime}, ${event.data.bytes} bytes)`);
      break;
    case "webhook.test":
      console.log(`test notification for endpoint ${event.data.endpointId}`);
      break;
    default:
      console.log(`${event.type} received`);
  }
}

const server = createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/hooks/influence") {
    res.writeHead(404).end();
    return;
  }
  let event: WebhookEvent;
  try {
    const body = await rawBody(req);
    event = webhooks.constructEvent(body, req.headers[webhooks.HEADERS.signature] as string | undefined, secret);
  } catch (error) {
    const refused = error instanceof WebhookVerificationError;
    console.warn(`delivery ${String(req.headers[webhooks.HEADERS.delivery])} refused: ${String(error)}`);
    // A 4xx or 5xx makes the API retry the delivery later.
    res.writeHead(refused ? 400 : 500, { "content-type": "text/plain" }).end(refused ? "invalid signature\n" : "error\n");
    return;
  }
  res.writeHead(204).end();
  if (seen.has(event.id)) return;
  seen.add(event.id);
  handle(event);
});

server.listen(port, () => console.log(`listening on http://localhost:${port}/hooks/influence`));
