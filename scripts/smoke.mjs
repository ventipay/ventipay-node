/**
 * The built package, used the way an application does, on whichever Node.js
 * runs this file. The tests run the TypeScript sources and need a recent
 * Node.js for that; this needs nothing but `dist/`, so the continuous
 * integration runs it on the oldest version the package supports.
 *
 *   yarn build && node scripts/smoke.mjs
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import VentiPay, { VentiPayNotFoundError, webhooks } from '../dist/esm/index.js';

const ventipay = createRequire(import.meta.url)('../dist/cjs/entry.cjs');

const answers = (...scripted) => {
  const sent = [];
  const fetch = async (url, init) => {
    sent.push({ url, ...init });
    const { status = 200, body } = scripted.shift();
    return new Response(JSON.stringify(body), { status, headers: { 'x-request-id': 'req_1' } });
  };
  return { fetch, sent };
};

const exercise = async (venti, NotFoundError) => {
  const { fetch, sent } = answers(
    { body: { id: 'chk_1', object: 'checkout' } },
    { body: { object: 'list', data: [{ id: 'cus_1' }], has_more: true } },
    { body: { object: 'list', data: [{ id: 'cus_2' }], has_more: false } },
    { status: 404, body: { error: { type: 'invalid_request_error', code: 'not_found' } } },
  );
  const client = venti(fetch);

  const checkout = await client.checkouts.create({ currency: 'clp', items: [{ name: 'Pedido', unit_price: 1000, quantity: 1 }] });
  assert.equal(checkout.id, 'chk_1');
  assert.equal(checkout.lastResponse.requestId, 'req_1');
  assert.equal(sent[0].method, 'POST');
  assert.match(new Headers(sent[0].headers).get('idempotency-key'), /^[0-9a-f-]{36}$/);

  const customers = [];
  for await (const customer of client.customers.list()) {
    customers.push(customer.id);
  }
  assert.deepEqual(customers, ['cus_1', 'cus_2']);

  await assert.rejects(client.payments.retrieve('pay_0'), NotFoundError);
  await assert.rejects(client.payments.retrieve(''), /An id is required/);
};

await exercise((fetch) => new VentiPay('key_test', { fetch, maxRetries: 0 }), VentiPayNotFoundError);
await exercise((fetch) => ventipay('key_test', { fetch, maxRetries: 0 }), ventipay.VentiPayNotFoundError);

const body = JSON.stringify({ id: 'evt_1', type: 'checkout.paid', live: false, data: {} });
assert.equal(webhooks.constructEvent(body, webhooks.generateTestHeader(body, 'whsec_test'), 'whsec_test').type, 'checkout.paid');
assert.equal(ventipay.webhooks.constructEvent(body, ventipay.webhooks.generateTestHeader(body, 'whsec_test'), 'whsec_test').id, 'evt_1');

console.log(`The built package works on Node.js ${process.versions.node}`);
