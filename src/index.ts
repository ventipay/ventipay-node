import { APIClient } from './core/client.ts';
import type { ClientOptions } from './core/client.ts';
import * as errors from './core/errors.ts';
import * as webhooks from './core/webhooks.ts';

/**
 * The Venti API client.
 *
 *   import VentiPay from '@ventipay/ventipay';
 *   const venti = new VentiPay('key_...');
 *
 * Resources (venti.checkouts, venti.customers, ...) are generated from the
 * API's OpenAPI document and are added by the generator; this class is the
 * part written by hand.
 */
export class VentiPay extends APIClient {
  static readonly errors = errors;
  static readonly webhooks = webhooks;

  readonly errors = errors;
  readonly webhooks = webhooks;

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
export { VERSION } from './version.ts';
export { webhooks };
export type { VerifyOptions, WebhookEvent } from './core/webhooks.ts';
