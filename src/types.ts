/**
 * Shapes of the Influence REST API v1 (https://api.influence.tech/v1).
 * They mirror the server's contract one to one: ids are UUID strings, dates are ISO 8601 strings
 * and credits are integers (1 credit = 0.01 USD).
 */

/** Body of every error answer. `code` is the stable, machine-readable part. */
export interface ErrorBody {
  error: { code: string; message: string; [field: string]: unknown };
  requestId?: string;
  [field: string]: unknown;
}
