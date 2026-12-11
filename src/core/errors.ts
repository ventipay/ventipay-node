/**
 * Every failure the SDK reports is a VentiPayError.
 *
 * The API answers an error as `{ error: { type, code, message, detail, messages } }`.
 * `type` says what kind of failure it is and picks the class; `code` says which
 * one exactly and is what to branch on; `message` is the API's own sentence
 * for it, in Spanish.
 */
export interface APIErrorBody {
  type?: string;
  code?: string;
  message?: string;
  detail?: string;
  messages?: unknown;
}

export interface VentiPayErrorParams {
  message?: string;
  type?: string;
  code?: string;
  detail?: string;
  messages?: unknown;
  status?: number;
  requestId?: string;
  headers?: Record<string, string>;
  cause?: unknown;
}

const DEFAULT_MESSAGE = 'An error occurred while communicating with the Venti API';

export class VentiPayError extends Error {
  /** The API's error type (`invalid_request_error`, `charge_error`, ...). */
  readonly type: string | undefined;
  /** The API's error code (`checkout_already_paid`, `insufficient_funds`, ...). */
  readonly code: string | undefined;
  /** An optional complement to the code, such as which field is invalid. */
  readonly detail: string | undefined;
  /** Per-field messages of a validation error. */
  readonly messages: unknown;
  /** HTTP status of the response, when there was one. */
  readonly status: number | undefined;
  /** `X-Request-Id` of the response: quote it when asking Venti about a failure. */
  readonly requestId: string | undefined;
  readonly headers: Record<string, string>;

  constructor(params: VentiPayErrorParams = {}) {
    super(params.message || DEFAULT_MESSAGE, params.cause === undefined ? undefined : { cause: params.cause });
    this.name = new.target.name;
    this.type = params.type;
    this.code = params.code;
    this.detail = params.detail;
    this.messages = params.messages;
    this.status = params.status;
    this.requestId = params.requestId;
    this.headers = params.headers ?? {};
  }
}

/*
 * The class names are the ones 1.x used, so code that checks `error.name`
 * keeps matching. The connection, timeout and signature errors are new in 2.x.
 */

/** The API key is missing, wrong, expired or lacks the scope (401, 403). */
export class VentiPayAuthError extends VentiPayError {}
/** The request is not valid: a bad parameter, or a state that does not allow it (400). */
export class VentiPayInvalidError extends VentiPayError {}
/** The object does not exist, or is not yours to see (404). */
export class VentiPayNotFoundError extends VentiPayInvalidError {}
/** The request was valid but could not be carried out (402). */
export class VentiPayRequestError extends VentiPayError {}
/** A charge was declined (402). `code` carries the decline reason. */
export class VentiPayChargeError extends VentiPayError {}
/** The idempotency key is in use by a request that has not answered (409). */
export class VentiPayIdempotencyError extends VentiPayError {}
/** Too many requests in too little time (429). */
export class VentiPayRateLimitError extends VentiPayError {}
/** Something failed on Venti's side (5xx), or the answer was not one the library knows. */
export class VentiPayUnknownError extends VentiPayError {}
/** No response arrived: the network failed. */
export class VentiPayConnectionError extends VentiPayError {}
/** No response arrived in time. */
export class VentiPayTimeoutError extends VentiPayConnectionError {}
/** A webhook's signature did not match its payload. */
export class VentiPaySignatureVerificationError extends VentiPayError {}

const BY_TYPE: Record<string, typeof VentiPayError> = {
  api_error: VentiPayUnknownError,
  authentication_error: VentiPayAuthError,
  charge_error: VentiPayChargeError,
  idempotency_error: VentiPayIdempotencyError,
  invalid_request_error: VentiPayInvalidError,
  rate_limit_error: VentiPayRateLimitError,
  request_error: VentiPayRequestError,
};

const byStatus = (status: number): typeof VentiPayError => {
  if (status === 401 || status === 403) {
    return VentiPayAuthError;
  }
  if (status === 409) {
    return VentiPayIdempotencyError;
  }
  if (status === 429) {
    return VentiPayRateLimitError;
  }
  if (status === 404) {
    return VentiPayNotFoundError;
  }
  if (status >= 400 && status < 500) {
    return VentiPayInvalidError;
  }
  return VentiPayUnknownError;
};

/**
 * The error for a response that was not a success. A body that is not the
 * API's error shape (a proxy's HTML page) still gives a typed error, by status.
 */
export const errorFromResponse = (
  status: number,
  body: unknown,
  headers: Record<string, string>,
): VentiPayError => {
  const error: APIErrorBody = (typeof body === 'object' && body !== null && typeof (body as { error?: unknown }).error === 'object'
    && (body as { error?: unknown }).error !== null)
    ? (body as { error: APIErrorBody }).error
    : {};
  // Read as an own property: a type the library does not know is not one, whatever it is called.
  const known = typeof error.type === 'string' && Object.hasOwn(BY_TYPE, error.type) ? BY_TYPE[error.type] : undefined;
  const typed = error.type === 'invalid_request_error' && error.code === 'not_found' ? VentiPayNotFoundError : known;
  const ErrorClass = typed ?? byStatus(status);
  return new ErrorClass({
    message: error.message,
    type: error.type,
    code: error.code,
    detail: error.detail,
    messages: error.messages,
    status,
    requestId: headers['x-request-id'],
    headers,
  });
};
