// Text to image: pick an image model, generate one image, save it.
// Run: INFLUENCE_API_KEY=ik_test_... node --experimental-strip-types examples/text-to-image.ts "a lighthouse at dawn"
import { writeFile } from "node:fs/promises";
import { JobFailedError, influence } from "@influence-tech/client";

const prompt = process.argv[2] ?? "A lighthouse on a cliff at dawn, soft fog, 35mm photo";

const [model] = (await influence.models.find({ mode: "t2i" })).filter((m) => !m.locked);
if (model === undefined) throw new Error("No text-to-image model is available on this org's plan.");
console.log(`Model: ${model.name} (${model.credits ?? "?"} credits)`);

try {
  const job = await influence.subscribe(model.id, {
    mode: "t2i",
    input: { prompt },
    timeout: 5 * 60_000,
  });
  const output = job.outputs[0];
  if (output === undefined) throw new Error(`Job ${job.id} completed without an output.`);
  const asset = await influence.assets.get(output.assetId);
  const bytes = await influence.assets.download(asset.id, { waitForUrl: true });
  const file = `image-${job.id}.${asset.mime.split("/")[1] ?? "bin"}`;
  await writeFile(file, Buffer.from(bytes));
  console.log(`Saved ${file} (${bytes.byteLength} bytes, ${job.credits} credits)`);
} catch (error) {
  if (error instanceof JobFailedError) {
    console.error(`Generation ${error.code}${error.retryable ? " (worth retrying)" : ""}`);
    process.exitCode = 1;
  } else {
    throw error;
  }
}
