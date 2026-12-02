// Smoke test of the built package: loads dist through the package's own `exports` map, once as ESM
// and once as CJS, and checks the fixed webhook signature vector (computed with openssl) in both.
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

const SECRET = "test_webhook_secret_0123456789";
const T = 1795611600;
const BODY =
  '{"id":"5b1e8c2a-7d3f-4a6b-9c0e-1f2a3b4c5d6e","object":"event","type":"job.completed","createdAt":"2026-11-25T13:00:00.000Z","data":{"jobId":"8d2e6f14-3c5a-4b7e-9f20-6a1d3c5e7b90","status":"completed","modelId":"3f1c2a9e-5b7d-4c8e-9a1f-2d6b8e4c7a10","credits":105,"outputs":[{"assetId":"0c9b8a7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d","kind":"video"}],"error":null,"completedAt":"2026-11-25T12:59:58.000Z"}}';
const V1 = "e6a648f1d737ca0ddba440bac940a60ecbeee10a64261f42f155c66c8dc00d41";
const HEADER = `t=${T},v1=${V1}`;
const NOW = new Date(T * 1000);

function check(format, pkg) {
  assert.equal(pkg.VERSION, "0.3.0", `${format}: VERSION`);
  assert.equal(typeof pkg.createInfluenceClient, "function", `${format}: createInfluenceClient`);
  assert.equal(typeof pkg.influence.subscribe, "function", `${format}: influence`);
  const { webhooks } = pkg;
  assert.equal(webhooks.SIGNATURE_HEADER, "Influence-Signature", `${format}: header constant`);
  assert.equal(webhooks.computeSignature(SECRET, T, BODY), V1, `${format}: computeSignature`);
  assert.equal(webhooks.verifySignature(SECRET, HEADER, BODY, { now: NOW }), true, `${format}: valid vector`);
  assert.equal(webhooks.verifySignature(SECRET, HEADER, `${BODY} `, { now: NOW }), false, `${format}: changed body`);
  assert.equal(
    webhooks.verifySignature(SECRET, HEADER, BODY, { now: new Date((T + 301) * 1000) }),
    false,
    `${format}: old timestamp`,
  );
  const event = webhooks.constructEvent(BODY, HEADER, SECRET, { now: NOW });
  assert.equal(event.type, "job.completed", `${format}: constructEvent`);
  assert.throws(() => pkg.createInfluenceClient({ apiKey: "sk_live_nope" }), pkg.InfluenceError, `${format}: key check`);
  const client = pkg.createInfluenceClient({ apiKey: "ik_test_smoke_0123456789" });
  assert.equal(typeof client.jobs.listAll, "function", `${format}: client`);
  console.log(`${format}: ok (v1 ${V1.slice(0, 12)}...)`);
}

const esm = await import("@influence-tech/client");
const cjs = require("@influence-tech/client");
check("esm", esm);
check("cjs", cjs);
assert.deepEqual(Object.keys(cjs).sort(), Object.keys(esm).sort(), "esm and cjs export the same names");
assert.notEqual(esm.createInfluenceClient, cjs.createInfluenceClient, "esm and cjs are two separate builds");
console.log(`smoke: ok, ${Object.keys(esm).length} exports in both formats`);
