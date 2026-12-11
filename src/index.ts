import type { ClientOptions } from './core/client.ts';
import * as errors from './core/errors.ts';
import * as webhooks from './core/webhooks.ts';
import { Resources, Webhooks } from './generated/resources.ts';

/**
 * The Venti API client.
 *
 *   import VentiPay from '@ventipay/ventipay';
 *   const venti = new VentiPay('key_...');
 *
 * The resources (venti.checkouts, venti.customers, ...) and their types are
 * generated from the API's OpenAPI document (scripts/generate.mjs).
 */
export class VentiPay extends Resources {
  static readonly errors = errors;
  static readonly webhooks = webhooks;

  readonly errors = errors;
  // The webhooks resource of the API, plus the helpers to verify a delivery.
  override readonly webhooks: Webhooks & typeof webhooks = Object.assign(new Webhooks(this), webhooks);

  constructor(apiKey: string, options: ClientOptions = {}) {
    super(apiKey, options);
  }
}

export default VentiPay;

export {
  VentiPayAuthError,
  VentiPayChargeError,
  VentiPayConnectionError,
  VentiPayError,
  VentiPayIdempotencyError,
  VentiPayInvalidError,
  VentiPayNotFoundError,
  VentiPayRateLimitError,
  VentiPayRequestError,
  VentiPaySignatureVerificationError,
  VentiPayTimeoutError,
  VentiPayUnknownError,
} from './core/errors.ts';
export type { VentiPayErrorParams } from './core/errors.ts';
export { APIClient } from './core/client.ts';
export type {
  ClientOptions,
  Fetch,
  HTTPMethod,
  LastResponse,
  RequestOptions,
  RequestParams,
  WithResponse,
} from './core/client.ts';
export { ListPromise } from './core/pagination.ts';
export type { List, ListParams, ToArrayOptions } from './core/pagination.ts';
export type * from './generated/types.ts';
export { VERSION } from './version.ts';
export { webhooks };
export type { VerifyOptions, WebhookEvent } from './core/webhooks.ts';
