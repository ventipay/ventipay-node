import type { Fetch } from '../src/core/client.ts';

export interface SentRequest {
  url: string;
  method: string;
  /** By name in lower case, which is how they travel. */
  headers: Record<string, string>;
  /** The parsed JSON, or the form of an upload. */
  body: unknown;
  signal: AbortSignal | null | undefined;
}

type Answer = { status?: number; body?: unknown; headers?: Record<string, string> } | Error | ((request: SentRequest) => Promise<Response>);

/**
 * A fetch that answers from a script, one entry per call, and records what it was sent.
 */
export const scriptedFetch = (...answers: Answer[]): { fetch: Fetch; sent: SentRequest[] } => {
  const sent: SentRequest[] = [];
  const queue = [...answers];
  const fetch: Fetch = async (url, init) => {
    const request: SentRequest = {
      url,
      method: String(init.method),
      headers: Object.fromEntries(new Headers(init.headers)),
      body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : init.body,
      signal: init.signal,
    };
    sent.push(request);
    const answer = queue.shift();
    if (answer === undefined) {
      throw new Error(`unexpected request #${sent.length}: ${request.method} ${url}`);
    }
    if (answer instanceof Error) {
      throw answer;
    }
    if (typeof answer === 'function') {
      return answer(request);
    }
    // Nothing at all when the script gives no body: a 204 cannot be built with one, even empty.
    const body = answer.body === undefined ? null : (typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body));
    return new Response(body, { status: answer.status ?? 200, headers: answer.headers });
  };
  return { fetch, sent };
};

// A failure the client retries at once instead of backing off.
export const RETRY_NOW = { 'retry-after': '0' };
