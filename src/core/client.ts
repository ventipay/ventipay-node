import { randomUUID } from 'node:crypto';

import {
  VentiPayUnknownError,
  VentiPayConnectionError,
  VentiPayTimeoutError,
  VentiPayError,
  errorFromResponse,
} from './errors.ts';
import { resolvePath } from './params.ts';
import type { PathTemplate } from './params.ts';
import { serializeQuery } from './query.ts';
import type { Query } from './query.ts';
import { VERSION } from '../version.ts';

/**
 * The HTTP core every resource method goes through: authentication, JSON,
 * timeouts, and retries that cannot run an operation twice.
 *
 * Every write (anything but GET) is sent with an `Idempotency-Key`, so a retry
 * after a timeout or a dropped connection gets the first attempt's answer
 * instead of creating a second payment. Pass your own key to make a retry of
 * yours, in another process or after a crash, safe in the same way.
 */
export type HTTPMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export interface ClientOptions {
  /** Base URL of the API. Default `https://api.ventipay.com/v1`. */
  baseUrl?: string;
  /** Milliseconds to wait for each attempt. Default 60 000. `0` waits without limit. */
  timeout?: number;
  /** How many times a failed request is tried again. Default 2. */
  maxRetries?: number;
  /** A `fetch` to use instead of the global one (a proxy agent, a test double). */
  fetch?: Fetch;
  /** Your integration, appended to the `User-Agent`: `{ name: 'my-plugin', version: '1.2.0' }`. */
  appInfo?: { name: string; version?: string };
  /** @deprecated The 1.x way to point at another server. Use `baseUrl`. */
  host?: string;
  /** @deprecated The 1.x way to point at another server. Use `baseUrl`. */
  port?: string | number;
  /** @deprecated The 1.x way to point at another server (`'http:'` or `'https:'`). Use `baseUrl`. */
  schema?: string;
}

export interface RequestOptions {
  /** Makes this request safe to send again: the API runs it once per key. Generated for writes when omitted. */
  idempotencyKey?: string;
  /** Overrides the client's timeout for this request, in milliseconds. */
  timeout?: number;
  /** Overrides the client's retries for this request. */
  maxRetries?: number;
  /** Cancels the request (and its retries). */
  signal?: AbortSignal;
  /** Extra headers for this request. */
  headers?: Record<string, string>;
}

export interface RequestParams extends RequestOptions {
  query?: Query;
  body?: unknown;
}

/** What the API answered with, kept next to the parsed object as `lastResponse`. */
export interface LastResponse {
  status: number;
  headers: Record<string, string>;
  /** `X-Request-Id`: quote it when asking Venti about a request. */
  requestId: string | undefined;
  /** True when the answer is the stored one of an earlier request with the same idempotency key. */
  idempotentReplayed: boolean;
}

export type WithResponse<T> = T & { readonly lastResponse: LastResponse };

const DEFAULT_HOST = 'api.ventipay.com';
const DEFAULT_SCHEMA = 'https:';
const BASE_PATH = '/v1';
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_RETRIES = 2;
const INITIAL_RETRY_DELAY_MS = 500;
const MAX_RETRY_DELAY_MS = 8_000;
const MAX_RETRY_AFTER_MS = 60_000;
// The first attempt is still running on the server: asking again at once only gets the same answer.
const KEY_IN_USE_MIN_DELAY_MS = 2_000;
const IDEMPOTENCY_KEY_MAX_LENGTH = 255;
// The longest wait a timer holds: past it, Node fires the timer at once.
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

// A gateway that could not reach the API, or the API shedding load: the request did not run.
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);
const IDEMPOTENCY_KEY_IN_USE = 'idempotency_key_in_use';

// What an HTTP header value may carry without fetch refusing it.
const HEADER_SAFE = /^[\x20-\x7E]+$/;

const invalid = (message: string): never => {
  throw new VentiPayError({ message });
};

const checkTimeout = (timeout: number): number => {
  if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout < 0 || timeout > MAX_TIMEOUT_MS) {
    invalid(`timeout must be a number of milliseconds from 0 to ${MAX_TIMEOUT_MS} (0 waits without limit)`);
  }
  return timeout;
};

const checkMaxRetries = (maxRetries: number): number => {
  if (!Number.isInteger(maxRetries) || maxRetries < 0) {
    invalid('maxRetries must be a whole number, 0 or more (0 never retries)');
  }
  return maxRetries;
};

const checkHeaderValue = (name: string, value: string): string => {
  if (typeof value !== 'string' || !HEADER_SAFE.test(value)) {
    invalid(`${name} must be a non-empty string of printable ASCII characters`);
  }
  return value;
};

// 1.x took { schema, host, port } instead of a URL; a client configured that way keeps its server.
const baseUrlOf = (options: ClientOptions): string => {
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- the one place that reads the 1.x options
  const { schema, host, port } = options;
  const legacy = host !== undefined || port !== undefined || schema !== undefined;
  const url = options.baseUrl
    ?? (legacy
      ? `${schema ?? DEFAULT_SCHEMA}//${host ?? DEFAULT_HOST}${port === undefined ? '' : `:${port}`}${BASE_PATH}`
      : `${DEFAULT_SCHEMA}//${DEFAULT_HOST}${BASE_PATH}`);
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      invalid(`baseUrl must be an http or https URL, got "${url}"`);
    }
  } catch (error) {
    if (error instanceof VentiPayError) {
      throw error;
    }
    invalid(`baseUrl is not a valid URL: "${url}"`);
  }
  return url.replace(/\/+$/, '');
};

const headersOf = (response: Response): Record<string, string> => {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  return headers;
};

const parse = (text: string): unknown => {
  if (text === '') {
    return undefined;
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

const NO_CONTENT = 204;

const sleep = (ms: number, signal: AbortSignal | undefined): Promise<void> => new Promise((resolve, reject) => {
  if (signal?.aborted) {
    reject(signal.reason);
    return;
  }
  const onAbort = (): void => {
    clearTimeout(timer);
    reject(signal?.reason);
  };
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', onAbort);
    resolve();
  }, ms);
  signal?.addEventListener('abort', onAbort, { once: true });
});

interface Answer {
  ok: boolean;
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

export class APIClient {
  readonly baseUrl: string;
  readonly timeout: number;
  readonly maxRetries: number;
  readonly #authorization: string;
  readonly #fetch: Fetch;
  readonly #userAgent: string;

  constructor(apiKey: string, options: ClientOptions = {}) {
    if (typeof apiKey !== 'string' || apiKey.trim() === '') {
      invalid('An API key is required: new VentiPay("key_...")');
    }
    this.baseUrl = baseUrlOf(options);
    this.timeout = checkTimeout(options.timeout ?? DEFAULT_TIMEOUT_MS);
    this.maxRetries = checkMaxRetries(options.maxRetries ?? DEFAULT_MAX_RETRIES);
    this.#authorization = `Basic ${Buffer.from(`${apiKey}:`).toString('base64')}`;
    this.#fetch = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
    const app = options.appInfo
      ? ` ${checkHeaderValue('appInfo.name', options.appInfo.name)}${options.appInfo.version ? `/${checkHeaderValue('appInfo.version', options.appInfo.version)}` : ''}`
      : '';
    this.#userAgent = `ventipay-node/${VERSION} node/${process.versions.node}${app}`;
  }

  async request<T>(method: HTTPMethod, path: string | PathTemplate, params: RequestParams = {}): Promise<WithResponse<T>> {
    const isWrite = method !== 'GET';
    if (!isWrite && params.body !== undefined) {
      invalid('A GET request cannot carry a body: pass its parameters as query');
    }
    const timeout = checkTimeout(params.timeout ?? this.timeout);
    const maxRetries = checkMaxRetries(params.maxRetries ?? this.maxRetries);
    const query = serializeQuery(params.query);
    const url = `${this.baseUrl}${resolvePath(path)}${query ? `?${query}` : ''}`;

    const headers = new Headers({
      Accept: 'application/json',
      Authorization: this.#authorization,
      'User-Agent': this.#userAgent,
    });
    // Set one by one: a header of the caller replaces the client's own however its name is cased.
    for (const [name, value] of Object.entries(params.headers ?? {})) {
      headers.set(name, value);
    }
    // A form (file uploads) goes as it is: fetch writes its multipart header.
    const isForm = typeof FormData !== 'undefined' && params.body instanceof FormData;
    const body = params.body === undefined || isForm ? (params.body as FormData | undefined) : JSON.stringify(params.body);
    if (body !== undefined && !isForm && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    if (isWrite) {
      // One key for every attempt of this call: that is what makes retrying it safe.
      // A caller that set the header itself named the key just the same.
      const idempotencyKey = params.idempotencyKey ?? headers.get('Idempotency-Key') ?? randomUUID();
      if (idempotencyKey.length > IDEMPOTENCY_KEY_MAX_LENGTH) {
        invalid(`idempotencyKey must be at most ${IDEMPOTENCY_KEY_MAX_LENGTH} characters`);
      }
      headers.set('Idempotency-Key', checkHeaderValue('idempotencyKey', idempotencyKey));
    }

    // The first attempt that got no answer. If the retries then only find its
    // key still in use, this is the error that says what happened.
    let lost: VentiPayConnectionError | undefined;

    for (let attempt = 0; ; attempt += 1) {
      const canRetry = attempt < maxRetries;
      const backoff = Math.min(INITIAL_RETRY_DELAY_MS * 2 ** attempt, MAX_RETRY_DELAY_MS);
      // Jitter: clients that failed together do not come back together.
      let delay = backoff * (0.5 + Math.random() / 2);

      let answer: Answer | undefined;
      try {
        answer = await this.#attempt(url, method, headers, body, timeout, params.signal);
      } catch (error) {
        if (!(error instanceof VentiPayConnectionError) || !canRetry) {
          throw error;
        }
        lost ??= error;
      }

      if (answer) {
        if (answer.ok) {
          return this.#withResponse<T>(method, answer);
        }
        const failure = errorFromResponse(answer.status, answer.body, answer.headers);
        const keyInUse = failure.code === IDEMPOTENCY_KEY_IN_USE;
        // A stored answer comes back the same every time, whatever its status.
        const replayed = answer.headers['idempotent-replayed'] === 'true';
        const retryable = !replayed && (
          RETRYABLE_STATUSES.has(answer.status)
          || keyInUse
          // A write that failed on the server may have done part of its work; a read has not.
          || (failure instanceof VentiPayUnknownError && !isWrite)
        );
        if (!canRetry || !retryable) {
          throw keyInUse && lost ? lost : failure;
        }
        const seconds = Number(answer.headers['retry-after']);
        if (answer.headers['retry-after'] !== undefined && Number.isFinite(seconds) && seconds >= 0) {
          delay = Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
        } else if (keyInUse) {
          delay = Math.max(delay, KEY_IN_USE_MIN_DELAY_MS);
        }
      }

      await sleep(delay, params.signal);
    }
  }

  /**
   * One attempt, body included: the timeout covers the whole answer, and
   * running out of it anywhere is a timeout, not a lost connection.
   */
  async #attempt(
    url: string,
    method: HTTPMethod,
    headers: Headers,
    body: string | FormData | undefined,
    timeout: number,
    callerSignal: AbortSignal | undefined,
  ): Promise<Answer> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = timeout > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeout)
      : undefined;
    const onCallerAbort = (): void => controller.abort(callerSignal?.reason);
    if (callerSignal?.aborted) {
      onCallerAbort();
    }
    callerSignal?.addEventListener('abort', onCallerAbort, { once: true });

    try {
      const response = await this.#fetch(url, {
        method,
        headers,
        body,
        signal: controller.signal,
      });
      return {
        ok: response.ok,
        status: response.status,
        headers: headersOf(response),
        body: parse(await response.text()),
      };
    } catch (error) {
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- set by the timer, which the compiler does not follow
      if (timedOut) {
        throw new VentiPayTimeoutError({ message: `The Venti API did not answer within ${timeout} ms`, cause: error });
      }
      if (callerSignal?.aborted) {
        throw callerSignal.reason ?? error;
      }
      throw new VentiPayConnectionError({ message: 'Could not reach the Venti API', cause: error });
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    }
  }

  #withResponse<T>(method: HTTPMethod, { status, headers, body }: Answer): WithResponse<T> {
    // The API answers a success with a JSON object. Anything else under a 2xx (a
    // page of a proxy, an answer cut short) is not the object the caller was
    // promised, and passing it on as one would hide that until a field is read.
    const parsed = body === undefined && status === NO_CONTENT ? {} : body;
    if (typeof parsed !== 'object' || parsed === null) {
      throw new VentiPayUnknownError({
        message: `The Venti API answered ${status} with a body that is not JSON${method === 'GET' ? '' : '. The operation may have been carried out'}`,
        status,
        requestId: headers['x-request-id'],
        headers,
      });
    }
    const value = parsed as T;
    const lastResponse: LastResponse = {
      status,
      headers,
      requestId: headers['x-request-id'],
      idempotentReplayed: headers['idempotent-replayed'] === 'true',
    };
    Object.defineProperty(value, 'lastResponse', { value: lastResponse, enumerable: false });
    return value as WithResponse<T>;
  }
}
