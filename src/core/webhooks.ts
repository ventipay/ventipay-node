import { createHmac, timingSafeEqual } from 'node:crypto';

import { VentiPayError, VentiPaySignatureVerificationError } from './errors.ts';

/**
 * Webhook verification. Venti signs every delivery with the endpoint's secret
 * and sends the result in the `venti-signature` header:
 *
 *   venti-signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">
 *
 * Verify with the body exactly as it arrived (a string or bytes), before any
 * JSON parsing: parsing and serializing again can change it.
 *
 *   const event = venti.webhooks.constructEvent(rawBody, req.headers['venti-signature'], secret);
 */
export const SIGNATURE_HEADER = 'venti-signature';
export const DEFAULT_TOLERANCE_SECONDS = 300;

/** What a delivery carries. */
export interface WebhookEvent {
  id: string;
  /** What happened, such as `checkout.paid`. */
  type: string;
  /** False for an event of test mode. */
  live: boolean;
  /** The object the event is about, as it was when the event happened. */
  data: unknown;
}

export interface VerifyOptions {
  /** How old a delivery may be, in seconds. Default 300. Only `0` turns the check off. */
  tolerance?: number;
  /** The current time in unix seconds, for tests. */
  now?: number;
}

const parseHeader = (header: string): { timestamp: number; signatures: string[] } => {
  let timestamp = Number.NaN;
  const signatures: string[] = [];
  for (const part of header.split(',')) {
    const separator = part.indexOf('=');
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key === 't') {
      timestamp = Number(value);
    } else if (key === 'v1') {
      signatures.push(value);
    }
  }
  return { timestamp, signatures };
};

// Typed on the name, so the compiler knows the code after a call is not reached.
const fail: (message: string) => never = (message) => {
  throw new VentiPaySignatureVerificationError({ message });
};

/**
 * Throws VentiPaySignatureVerificationError unless `header` is a valid, recent
 * signature of `payload` by `secret`.
 */
export const verifySignature = (
  payload: string | Uint8Array,
  header: string | string[] | undefined | null,
  secret: string,
  options: VerifyOptions = {},
): void => {
  if (typeof secret !== 'string' || secret === '') {
    fail('A webhook secret is required to verify a signature');
  }
  if (typeof payload !== 'string' && !(payload instanceof Uint8Array)) {
    fail('The webhook payload must be the raw request body (a string or bytes), not a parsed object');
  }
  const tolerance = options.tolerance ?? DEFAULT_TOLERANCE_SECONDS;
  if (typeof tolerance !== 'number' || Number.isNaN(tolerance) || tolerance < 0) {
    throw new VentiPayError({ message: 'tolerance must be a number of seconds, 0 or more (0 turns the check off)' });
  }
  const value = Array.isArray(header) ? header[0] : header;
  if (typeof value !== 'string' || value === '') {
    fail(`The ${SIGNATURE_HEADER} header is missing`);
  }
  const { timestamp, signatures } = parseHeader(value);
  if (!Number.isFinite(timestamp) || signatures.length === 0) {
    fail(`The ${SIGNATURE_HEADER} header is malformed`);
  }

  const expected = createHmac('sha256', secret).update(`${timestamp}.`).update(payload).digest();
  const matches = signatures.some((signature) => {
    const given = Buffer.from(signature, 'hex');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
  if (!matches) {
    fail('The webhook signature does not match the payload: check the secret, and that the body is the raw one');
  }

  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (tolerance > 0 && Math.abs(now - timestamp) > tolerance) {
    fail('The webhook is older than the tolerance allows');
  }
};

/**
 * Verifies a delivery and returns its event.
 */
export const constructEvent = (
  payload: string | Uint8Array,
  header: string | string[] | undefined | null,
  secret: string,
  options: VerifyOptions = {},
): WebhookEvent => {
  verifySignature(payload, header, secret, options);
  const text = typeof payload === 'string' ? payload : Buffer.from(payload).toString('utf8');
  return JSON.parse(text) as WebhookEvent;
};

/** A signature header for `payload`, to test your own endpoint. */
export const generateTestHeader = (payload: string, secret: string, timestamp = Math.floor(Date.now() / 1000)): string => {
  const signature = createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex');
  return `t=${timestamp},v1=${signature}`;
};
