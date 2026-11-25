/**
 * The fixed webhook signature vector, computed with openssl independently of this library:
 *   printf '%s' "$T.$BODY" | openssl dgst -sha256 -hmac "$SECRET"
 */
export const VECTOR = {
  secret: "test_webhook_secret_0123456789",
  oldSecret: "old_webhook_secret_9876543210",
  timestamp: 1795611600,
  body: '{"id":"5b1e8c2a-7d3f-4a6b-9c0e-1f2a3b4c5d6e","object":"event","type":"job.completed","createdAt":"2026-11-25T13:00:00.000Z","data":{"jobId":"8d2e6f14-3c5a-4b7e-9f20-6a1d3c5e7b90","status":"completed","modelId":"3f1c2a9e-5b7d-4c8e-9a1f-2d6b8e4c7a10","credits":105,"outputs":[{"assetId":"0c9b8a7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d","kind":"video"}],"error":null,"completedAt":"2026-11-25T12:59:58.000Z"}}',
  v1: "e6a648f1d737ca0ddba440bac940a60ecbeee10a64261f42f155c66c8dc00d41",
  v1OldSecret: "1ff07bbaacc77ae4eb8f60734d41ba5b3414b08c1254f6c4660c6b5e4aa3291d",
  bodyBytes: 396,
} as const;

export const VECTOR_HEADER = `t=${VECTOR.timestamp},v1=${VECTOR.v1}`;
export const VECTOR_NOW = new Date(VECTOR.timestamp * 1000);
