// Image to video: animate an image asset (for example the output of text-to-image.ts), with an
// idempotency key so that a crash and rerun never pays twice, and a visible wait.
// Run: INFLUENCE_API_KEY=ik_test_... node --experimental-strip-types examples/image-to-video.ts <image-asset-id>
import { writeFile } from "node:fs/promises";
import { APITimeoutError, createInfluenceClient } from "@influence-tech/client";

const imageAssetId = process.argv[2];
if (imageAssetId === undefined) throw new Error("Usage: image-to-video.ts <image-asset-id>");

const client = createInfluenceClient({ pollInterval: 5_000, maxPollTime: 15 * 60_000 });

const [model] = (await client.models.find({ mode: "i2v" })).filter((m) => !m.locked && !m.degraded);
if (model === undefined) throw new Error("No image-to-video model is available right now.");

// The same key for the same source image: rerunning the script returns the first job (replayed).
const { job, replayed } = await client.jobs.create(
  {
    model: model.id,
    mode: "i2v",
    input: { image: imageAssetId, prompt: "Slow dolly-in, waves rolling, light drizzle", duration: 5 },
  },
  { idempotencyKey: `i2v-${imageAssetId}` },
);
console.log(`${replayed ? "Resumed" : "Started"} job ${job.id} on ${model.name}, ${job.credits} credits held`);

// Ctrl+C stops the local wait; the job keeps running on the server.
const controller = new AbortController();
process.once("SIGINT", () => controller.abort());

try {
  const done = await client.jobs.wait(job.id, { signal: controller.signal });
  if (done.status !== "completed") {
    console.error(`Job ${done.status}: ${done.error?.code ?? "no error code"}`);
    process.exit(1);
  }
  for (const output of done.outputs) {
    const bytes = await client.assets.download(output.assetId, { waitForUrl: true });
    await writeFile(`${output.assetId}.mp4`, Buffer.from(bytes));
    console.log(`Saved ${output.assetId}.mp4 (${bytes.byteLength} bytes)`);
  }
} catch (error) {
  if (error instanceof APITimeoutError && error.job !== undefined) {
    console.error(`Still ${error.job.status} after 15 minutes; check later with jobs.get("${job.id}").`);
    process.exit(1);
  }
  throw error;
}
