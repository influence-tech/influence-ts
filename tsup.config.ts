import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm", "cjs"],
  dts: true,
  clean: true,
  platform: "node",
  target: "node18",
  splitting: false,
  sourcemap: false,
  treeshake: true,
  // Keep "node:crypto" as written instead of rewriting it to "crypto".
  removeNodeProtocol: false,
});
