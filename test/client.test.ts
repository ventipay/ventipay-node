import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import {
  APIClient,
  VentiPayUnknownError,
  VentiPayAuthError,
  VentiPayChargeError,
  VentiPayConnectionError,
  VentiPayIdempotencyError,
  VentiPayInvalidError,
  VentiPayNotFoundError,
  VentiPayRateLimitError,
  VentiPayRequestError,
  VentiPayTimeoutError,
  VentiPayError,
} from '../src/index.ts';
import { RETRY_NOW, scriptedFetch } from './helpers.ts';

const client = (fetch: ReturnType<typeof scriptedFetch>['fetch'], options = {}) => new APIClient('key_test_123', { fetch, ...options });

test('a request carries the key as Basic auth, a User-Agent and a JSON body', async () => {
  const { fetch, sent } = scriptedFetch({ body: { id: 'chk_1' } });

  await client(fetch, { appInfo: { name: 'my-plugin', version: '1.2.0' } }).request('POST', '/checkouts', { body: { amount: 1000 } });

  const [request] = sent;
  assert.equal(request?.url, 'https://api.ventipay.com/v1/checkouts');
  assert.equal(request.method, 'POST');
  assert.equal(request.headers.authorization, `Basic ${Buffer.from('key_test_123:').toString('base64')}`);
  assert.match(String(request.headers['user-agent']), /^ventipay-node\/\d+\.\d+\.\d+\S* node\/\S+ my-plugin\/1\.2\.0$/);
  assert.equal(request.headers['content-type'], 'application/json');
  assert.deepEqual(request.body, { amount: 1000 });
});

test('the query string spells lists and nested objects the way the API reads them', async () => {
  const { fetch, sent } = scriptedFetch({ body: { object: 'list', data: [], has_more: false } });

  await client(fetch, { baseUrl: 'http://localhost:8081/v1/' }).request('GET', '/payments', {
    query: {
      expand: ['customer', 'payment_method'],
      limit: 5,
      created: { gte: '2026-01-01' },
      live: false,
      skipped: undefined,
      nothing: null,
    },
  });

  assert.equal(
    sent[0]?.url,
    'http://localhost:8081/v1/payments?expand%5B%5D=customer&expand%5B%5D=payment_method&limit=5&created%5Bgte%5D=2026-01-01&live=false',
  );
});

test('each object of a list keeps its place in the query, so two of them are not read as one', async () => {
  const { fetch, sent } = scriptedFetch({ body: {} });

  await client(fetch).request('GET', '/payments', { query: { items: [{ name: 'a', tags: ['x'] }, { name: 'b' }] } });

  assert.equal(decodeURIComponent(new URL(String(sent[0]?.url)).search), '?items[0][name]=a&items[0][tags][]=x&items[1][name]=b');
});

test('the answer is the parsed object, with the response kept beside it and out of the way', async () => {
  const { fetch } = scriptedFetch({ body: { id: 'cus_1' }, headers: { 'X-Request-Id': 'req_9', 'Idempotent-Replayed': 'true' } });

  const customer = await client(fetch).request<{ id: string }>('GET', '/customers/cus_1');

  assert.deepEqual({ ...customer }, { id: 'cus_1' });
  assert.equal(JSON.stringify(customer), '{"id":"cus_1"}');
  assert.equal(customer.lastResponse.status, 200);
  assert.equal(customer.lastResponse.requestId, 'req_9');
  assert.equal(customer.lastResponse.idempotentReplayed, true);
});

test('a success that is not a JSON object is an error, not an object with nothing in it', async () => {
  const page = { body: '<html>Sign in</html>', headers: { 'X-Request-Id': 'req_7' } };
  const { fetch, sent } = scriptedFetch(page, { body: '{"id":"chk_' }, { body: '' }, { body: '"ok"' }, page, { status: 204 });
  const venti = client(fetch);

  const error = await venti.request('GET', '/checkouts/chk_1').catch((caught: unknown) => caught);
  assert.ok(error instanceof VentiPayUnknownError);
  assert.match(error.message, /answered 200 with a body that is not JSON$/);
  assert.equal(error.status, 200);
  assert.equal(error.requestId, 'req_7');

  await assert.rejects(venti.request('GET', '/checkouts/chk_1'), VentiPayUnknownError);
  await assert.rejects(venti.request('GET', '/checkouts/chk_1'), VentiPayUnknownError);
  await assert.rejects(venti.request('GET', '/checkouts/chk_1'), VentiPayUnknownError);
  // A write may have run, and is not sent again to find out.
  await assert.rejects(venti.request('POST', '/checkouts', { body: {} }), /may have been carried out/);
  assert.equal(sent.length, 5);

  // No content is an answer: there is nothing to parse, and the response is still kept.
  const nothing = await venti.request('DELETE', '/things/th_1');
  assert.deepEqual({ ...nothing }, {});
  assert.equal(nothing.lastResponse.status, 204);
});

test('a write is sent with an idempotency key, the same one on every attempt; a read has none', async () => {
  const write = scriptedFetch({ status: 503, headers: RETRY_NOW }, { status: 503, headers: RETRY_NOW }, { body: { id: 'chk_1' } });
  await client(write.fetch).request('POST', '/checkouts', { body: {} });

  const keys = write.sent.map((request) => request.headers['idempotency-key']);
  assert.equal(keys.length, 3);
  assert.match(String(keys[0]), /^[0-9a-f-]{36}$/);
  assert.equal(new Set(keys).size, 1);

  const read = scriptedFetch({ body: { id: 'chk_1' } });
  await client(read.fetch).request('GET', '/checkouts/chk_1');
  assert.equal(read.sent[0]?.headers['idempotency-key'], undefined);

  const own = scriptedFetch({ body: { id: 'chk_1' } });
  await client(own.fetch).request('POST', '/checkouts', { body: {}, idempotencyKey: 'order-1042' });
  assert.equal(own.sent[0]?.headers['idempotency-key'], 'order-1042');
});

test('what did not run is tried again: a gateway error, a dropped connection, a rate limit, a key still in use', async () => {
  const inUse = { status: 409, body: { error: { type: 'idempotency_error', code: 'idempotency_key_in_use' } }, headers: RETRY_NOW };
  const { fetch, sent } = scriptedFetch(
    { status: 502, body: '<html>Bad Gateway</html>', headers: RETRY_NOW },
    new TypeError('fetch failed'),
    { status: 429, body: { error: { type: 'rate_limit_error' } }, headers: RETRY_NOW },
    inUse,
    { body: { id: 'pay_1' } },
  );

  const payment = await client(fetch, { maxRetries: 4 }).request<{ id: string }>('POST', '/payments', { body: {} });

  assert.equal(payment.id, 'pay_1');
  assert.equal(sent.length, 5);
});

test('an answer the API gave is final: a declined charge, a bad request, a failed write', async () => {
  const answers = [
    { status: 402, body: { error: { type: 'charge_error', code: 'insufficient_funds', message: 'Fondos insuficientes.' } } },
    { status: 400, body: { error: { type: 'invalid_request_error', code: 'invalid_amount' } } },
    { status: 500, body: { error: { type: 'api_error' } } },
  ];
  for (const answer of answers) {
    const { fetch, sent } = scriptedFetch(answer);
    await assert.rejects(client(fetch).request('POST', '/payments/pay_1/authorize', { body: {} }), VentiPayError);
    assert.equal(sent.length, 1, `status ${answer.status} must not be retried`);
  }
});

test('a read that failed on the server is tried again, a stored failure is not', async () => {
  const read = scriptedFetch({ status: 500, body: { error: { type: 'api_error' } }, headers: RETRY_NOW }, { body: { id: 'pay_1' } });
  await client(read.fetch).request('GET', '/payments/pay_1');
  assert.equal(read.sent.length, 2);

  const replayed = scriptedFetch({ status: 500, body: { error: { type: 'api_error' } }, headers: { ...RETRY_NOW, 'Idempotent-Replayed': 'true' } });
  await assert.rejects(client(replayed.fetch).request('GET', '/payments/pay_1'), VentiPayUnknownError);
  assert.equal(replayed.sent.length, 1);
});

test('retries stop at maxRetries, and a write that is never retried still carries its key', async () => {
  const exhausted = scriptedFetch({ status: 503, headers: RETRY_NOW }, { status: 503, headers: RETRY_NOW });
  await assert.rejects(client(exhausted.fetch, { maxRetries: 1 }).request('GET', '/balance'), VentiPayUnknownError);
  assert.equal(exhausted.sent.length, 2);

  const once = scriptedFetch({ status: 503, headers: RETRY_NOW });
  await assert.rejects(client(once.fetch, { maxRetries: 0 }).request('POST', '/checkouts', { body: {} }), VentiPayUnknownError);
  assert.equal(once.sent.length, 1);
  assert.match(String(once.sent[0]?.headers['idempotency-key']), /^[0-9a-f-]{36}$/);
});

// The waits of a call, in the order they were asked for, each one over at once.
const recordWaits = (t: TestContext, random: number): number[] => {
  const waits: number[] = [];
  const { setTimeout: wait } = globalThis;
  t.mock.method(globalThis, 'setTimeout', (run: () => void, ms: number) => {
    waits.push(ms);
    return wait(run, 0);
  });
  t.mock.method(Math, 'random', () => random);
  return waits;
};

test('each retry waits twice as long as the one before, up to a ceiling, and never all of it', async (t) => {
  const waits = recordWaits(t, 0);
  const { fetch } = scriptedFetch(...Array.from({ length: 6 }, () => ({ status: 503 })), { body: {} });

  await client(fetch, { maxRetries: 6, timeout: 0 }).request('GET', '/balance');

  // Half of 500, 1 000, 2 000, 4 000, 8 000 and 8 000 ms: the jitter takes up to half away.
  assert.deepEqual(waits, [250, 500, 1000, 2000, 4000, 4000]);
});

test('the wait the API asks for is the one kept, up to a minute', async (t) => {
  const waits = recordWaits(t, 0);
  const { fetch } = scriptedFetch({ status: 429, headers: { 'retry-after': '3' } }, { status: 503, headers: { 'retry-after': '3600' } }, { body: {} });

  await client(fetch, { timeout: 0 }).request('GET', '/balance');

  assert.deepEqual(waits, [3000, 60_000]);
});

test('a key still in use is not asked about again before two seconds', async (t) => {
  const waits = recordWaits(t, 0);
  const inUse = { status: 409, body: { error: { type: 'idempotency_error', code: 'idempotency_key_in_use' } } };
  const { fetch } = scriptedFetch(inUse, { body: {} });

  await client(fetch, { timeout: 0 }).request('POST', '/payments', { body: {} });

  assert.deepEqual(waits, [2000]);
});

test('a header of the caller replaces the one the client sends, however its name is written', async () => {
  const { fetch, sent } = scriptedFetch({ body: {} });

  await client(fetch).request('GET', '/balance', { headers: { accept: 'application/problem+json', 'X-Trace': 'abc' } });

  assert.equal(sent[0]?.headers.accept, 'application/problem+json');
  assert.equal(sent[0].headers['x-trace'], 'abc');
});

test('an idempotency key or a content type the caller wrote as a header is the one sent', async () => {
  const { fetch, sent } = scriptedFetch({ status: 503, headers: RETRY_NOW }, { body: {} }, { body: {} });
  const venti = client(fetch);

  await venti.request('POST', '/checkouts', { body: {}, headers: { 'idempotency-key': 'pedido-1042', 'content-type': 'application/json; charset=utf-8' } });
  assert.deepEqual(sent.map((request) => request.headers['idempotency-key']), ['pedido-1042', 'pedido-1042']);
  assert.equal(sent[0]?.headers['content-type'], 'application/json; charset=utf-8');

  // The option is the documented way, and wins when both are given.
  await venti.request('POST', '/checkouts', { body: {}, idempotencyKey: 'pedido-1043', headers: { 'Idempotency-Key': 'pedido-1042' } });
  assert.equal(sent[2]?.headers['idempotency-key'], 'pedido-1043');

  await assert.rejects(venti.request('POST', '/checkouts', { body: {}, headers: { 'Idempotency-Key': 'k'.repeat(256) } }), /at most 255/);
});

test('an error carries what the API said and which request it was', async () => {
  const { fetch } = scriptedFetch({
    status: 400,
    headers: { 'x-request-id': 'req_42' },
    body: {
      error: {
        type: 'invalid_request_error',
        code: 'invalid_amount',
        message: 'El monto no es válido.',
        detail: 'amount',
        messages: [{ path: 'amount' }],
      },
    },
  });

  await assert.rejects(client(fetch).request('POST', '/checkouts', { body: {} }), (error: unknown) => {
    assert.ok(error instanceof VentiPayInvalidError);
    assert.equal(error.name, 'VentiPayInvalidError');
    assert.equal(error.type, 'invalid_request_error');
    assert.equal(error.code, 'invalid_amount');
    assert.equal(error.message, 'El monto no es válido.');
    assert.equal(error.detail, 'amount');
    assert.deepEqual(error.messages, [{ path: 'amount' }]);
    assert.equal(error.status, 400);
    assert.equal(error.requestId, 'req_42');
    return true;
  });
});

test('each error type has its class, and a body that is not the API\'s still gets one by status', async () => {
  const cases: [number, unknown, typeof VentiPayError][] = [
    [401, { error: { type: 'authentication_error' } }, VentiPayAuthError],
    [402, { error: { type: 'request_error' } }, VentiPayRequestError],
    [402, { error: { type: 'charge_error' } }, VentiPayChargeError],
    [409, { error: { type: 'idempotency_error', code: 'something_else' } }, VentiPayIdempotencyError],
    [429, { error: { type: 'rate_limit_error' } }, VentiPayRateLimitError],
    [500, { error: { type: 'api_error' } }, VentiPayUnknownError],
    [403, '<html>Forbidden</html>', VentiPayAuthError],
    [404, undefined, VentiPayNotFoundError],
    [404, { error: { type: 'invalid_request_error', code: 'not_found' } }, VentiPayNotFoundError],
    [400, { error: { type: 'invalid_request_error', code: 'not_found_elsewhere' } }, VentiPayInvalidError],
    [504, 'Gateway Timeout', VentiPayUnknownError],
    // A type the library does not know, even one every object answers to, gets its class by status.
    [400, { error: { type: 'constructor' } }, VentiPayInvalidError],
  ];
  for (const [status, body, ErrorClass] of cases) {
    const { fetch } = scriptedFetch({ status, body });
    await assert.rejects(client(fetch, { maxRetries: 0 }).request('GET', '/x'), (error: unknown) => {
      assert.ok(error instanceof ErrorClass, `${status} should be a ${ErrorClass.name}`);
      assert.equal(error.status, status);
      return true;
    });
  }
});

test('an attempt that takes too long is a VentiPayTimeoutError, a kind of lost connection', async () => {
  const never = (): Promise<Response> => new Promise(() => { /* never settles */ });
  const hang = (request: { url: string }): Promise<Response> => never().then(() => new Response(request.url));
  const slow: ReturnType<typeof scriptedFetch>['fetch'] = (url, init) => new Promise((resolve, reject) => {
    init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    void hang({ url }).then(resolve);
  });

  await assert.rejects(new APIClient('key_test', { fetch: slow, timeout: 20, maxRetries: 0 }).request('GET', '/balance'), (error: unknown) => {
    assert.ok(error instanceof VentiPayTimeoutError);
    assert.ok(error instanceof VentiPayConnectionError);
    assert.match(error.message, /20 ms/);
    return true;
  });
});

test('a connection that keeps failing ends as a VentiPayConnectionError with its cause', async () => {
  const cause = new TypeError('fetch failed');
  const { fetch, sent } = scriptedFetch(cause);

  await assert.rejects(client(fetch, { maxRetries: 0 }).request('GET', '/balance'), (error: unknown) => {
    assert.ok(error instanceof VentiPayConnectionError);
    assert.equal(error.cause, cause);
    return true;
  });
  assert.equal(sent.length, 1);
});

test('aborting stops the request and its retries', async () => {
  const controller = new AbortController();
  const { fetch, sent } = scriptedFetch(() => {
    controller.abort(new Error('caller gave up'));
    return Promise.resolve(new Response('', { status: 503 }));
  });

  await assert.rejects(client(fetch).request('GET', '/balance', { signal: controller.signal }), /caller gave up/);
  assert.equal(sent.length, 1);
});

test('aborting while an attempt is on its way ends it with the caller\'s reason, not as a lost connection', async () => {
  const controller = new AbortController();
  const { fetch, sent } = scriptedFetch((request) => new Promise((resolve, reject) => {
    request.signal?.addEventListener('abort', () => reject(request.signal?.reason as Error));
    controller.abort(new Error('caller gave up'));
  }));

  await assert.rejects(client(fetch).request('POST', '/payments', { body: {}, signal: controller.signal }), (error: unknown) => {
    assert.ok(!(error instanceof VentiPayError));
    assert.match(String(error), /caller gave up/);
    return true;
  });
  assert.equal(sent.length, 1);
});

test('an API key is required', () => {
  assert.throws(() => new APIClient(''), VentiPayError);
  assert.throws(() => new APIClient(undefined as unknown as string), /API key is required/);
});

test('the error names are the ones 1.x used, so a check on error.name keeps matching', () => {
  const names = [
    VentiPayError,
    VentiPayAuthError,
    VentiPayChargeError,
    VentiPayNotFoundError,
    VentiPayInvalidError,
    VentiPayRequestError,
    VentiPayIdempotencyError,
    VentiPayRateLimitError,
    VentiPayUnknownError,
  ].map((ErrorClass) => new ErrorClass().name);

  assert.deepEqual(names, [
    'VentiPayError',
    'VentiPayAuthError',
    'VentiPayChargeError',
    'VentiPayNotFoundError',
    'VentiPayInvalidError',
    'VentiPayRequestError',
    'VentiPayIdempotencyError',
    'VentiPayRateLimitError',
    'VentiPayUnknownError',
  ]);
  assert.ok(new VentiPayNotFoundError() instanceof VentiPayInvalidError);
});

/* eslint-disable @typescript-eslint/no-deprecated -- the 1.x options are what this test is about */
test('a client configured the 1.x way, with schema, host and port, keeps its server', () => {
  assert.equal(new APIClient('key_test', { host: 'localhost', port: 8081, schema: 'http:' }).baseUrl, 'http://localhost:8081/v1');
  assert.equal(new APIClient('key_test', { host: 'api.example.com' }).baseUrl, 'https://api.example.com/v1');
  assert.equal(new APIClient('key_test', { host: 'ignored.example.com', baseUrl: 'http://localhost:9000/v1' }).baseUrl, 'http://localhost:9000/v1');
  assert.equal(new APIClient('key_test').baseUrl, 'https://api.ventipay.com/v1');
  assert.throws(() => new APIClient('key_test', { baseUrl: 'localhost:8081' }), /baseUrl/);
  assert.throws(() => new APIClient('key_test', { baseUrl: 'not a url' }), /baseUrl/);
});
/* eslint-enable @typescript-eslint/no-deprecated */

test('a date in the query is sent as ISO 8601, and a value that cannot be sent is refused instead of dropped', async () => {
  const { fetch, sent } = scriptedFetch({ body: { object: 'list', data: [], has_more: false } });

  await client(fetch).request('GET', '/payments', { query: { created: { gte: new Date('2026-01-01T00:00:00Z') }, limit: 5 } });
  assert.equal(sent[0]?.url, 'https://api.ventipay.com/v1/payments?created%5Bgte%5D=2026-01-01T00%3A00%3A00.000Z&limit=5');

  const refuse = (query: Record<string, unknown>): Promise<unknown> => client(scriptedFetch().fetch).request('GET', '/payments', { query: query as never });
  await assert.rejects(refuse({ created: new Map([['gte', 1]]) }), /"created" must be/);
  await assert.rejects(refuse({ status: () => 'paid' }), /"status" must be/);
  await assert.rejects(refuse({ created: { gte: new Date('nonsense') } }), /invalid date/);
});

test('running out of time while the body arrives is a timeout too', async () => {
  const stalled: ReturnType<typeof scriptedFetch>['fetch'] = (url, init) => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"id":'));
        init.signal?.addEventListener('abort', () => controller.error(init.signal?.reason));
      },
    });
    return Promise.resolve(new Response(body, { status: 200 }));
  };

  await assert.rejects(
    new APIClient('key_test', { fetch: stalled, timeout: 30, maxRetries: 0 }).request('GET', '/payments/pay_1'),
    VentiPayTimeoutError,
  );
});

test('a write that timed out and then only finds its key in use reports the timeout', async () => {
  const hang: ReturnType<typeof scriptedFetch>['fetch'] = (url, init) => new Promise((resolve, reject) => {
    init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
  });
  const inUse = { status: 409, body: { error: { type: 'idempotency_error', code: 'idempotency_key_in_use' } }, headers: RETRY_NOW };
  const later = scriptedFetch(inUse, inUse);
  let calls = 0;
  const fetch: ReturnType<typeof scriptedFetch>['fetch'] = (url, init) => {
    calls += 1;
    return calls === 1 ? hang(url, init) : later.fetch(url, init);
  };

  await assert.rejects(
    new APIClient('key_test', { fetch, timeout: 20 }).request('POST', '/payments/pay_1/authorize', { body: {} }),
    (error: unknown) => {
      assert.ok(error instanceof VentiPayTimeoutError, 'the timeout is what happened; the 409 only says the first attempt is still running');
      return true;
    },
  );
  assert.equal(calls, 3);

  // Without a lost attempt before it, a key in use is reported as itself.
  const only = scriptedFetch(inUse, inUse, inUse);
  await assert.rejects(client(only.fetch).request('POST', '/payments', { body: {} }), VentiPayIdempotencyError);
});

test('a stored answer is never asked for again, whatever its status', async () => {
  const { fetch, sent } = scriptedFetch({ status: 503, headers: { ...RETRY_NOW, 'Idempotent-Replayed': 'true' } });

  await assert.rejects(client(fetch).request('POST', '/checkouts', { body: {} }), VentiPayUnknownError);
  assert.equal(sent.length, 1);
});

test('a mistake in the call is reported as one, at once, and not retried as a network failure', async () => {
  const { fetch, sent } = scriptedFetch();
  const venti = client(fetch);

  await assert.rejects(venti.request('POST', '/checkouts', { body: {}, idempotencyKey: 'pedido-€1042' }), /idempotencyKey must be/);
  await assert.rejects(venti.request('POST', '/checkouts', { body: {}, idempotencyKey: 'k'.repeat(256) }), /at most 255/);
  await assert.rejects(venti.request('GET', '/balance', { timeout: Number.NaN }), /timeout must be/);
  await assert.rejects(venti.request('GET', '/balance', { timeout: 2 ** 31 }), /timeout must be/);
  await assert.rejects(venti.request('GET', '/balance', { body: { a: 1 } }), /GET request cannot carry a body/);
  assert.throws(() => client(fetch, { timeout: -1 }), /timeout must be/);
  for (const maxRetries of [Number.POSITIVE_INFINITY, Number.NaN, 1.5, -1, '2' as unknown as number]) {
    assert.throws(() => client(fetch, { maxRetries }), /maxRetries must be/);
    await assert.rejects(venti.request('GET', '/balance', { maxRetries }), /maxRetries must be/);
  }
  assert.throws(() => client(fetch, { appInfo: { name: 'plugin ñ' } }), /appInfo.name must be/);
  assert.equal(sent.length, 0);
});

test('a timeout of 0 waits without limit', async () => {
  const { fetch } = scriptedFetch({ body: { id: 'pay_1' } });

  const payment = await client(fetch, { timeout: 0 }).request<{ id: string }>('GET', '/payments/pay_1');

  assert.equal(payment.id, 'pay_1');
});
