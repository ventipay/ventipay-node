import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';

import { Webhooks } from '../src/generated/resources.ts';
import { ListPromise, VentiPay, webhooks } from '../src/index.ts';
import { generate } from '../scripts/generate.mjs';
import { scriptedFetch } from './helpers.ts';

interface LegacyMethod { name: string; method: string; path: string }
interface LegacyResource { name: string; methods: LegacyMethod[] }

const { files, operations } = generate();

// The two methods of 1.x that 2.x leaves behind: both ask for the payer's session
// in their wallet, which an API key is not, so neither ever worked.
const DROPPED = ['financial_accounts.repaymentCheckout', 'statements.repaymentCheckout'];

const everyLegacy = createRequire(import.meta.url)('../v1/resources.js') as LegacyResource[];
const legacy = everyLegacy.map((resource) => ({
  ...resource,
  methods: resource.methods.filter((method) => !DROPPED.includes(`${resource.name}.${method.name}`)),
}));

const client = (...answers: Parameters<typeof scriptedFetch>) => {
  const { fetch, sent } = scriptedFetch(...answers);
  return { venti: new VentiPay('key_test', { fetch, maxRetries: 0 }), sent };
};

test('src/generated is what the generator writes from openapi/venti.json (run `yarn generate`)', () => {
  for (const [name, content] of Object.entries(files)) {
    assert.equal(readFileSync(new URL(`../src/generated/${name}`, import.meta.url), 'utf8'), content, `${name} is stale`);
  }
});

test('every resource and method of 1.x is still there, under the same name, but the two that never worked', () => {
  const venti = new VentiPay('key_test') as unknown as Record<string, Record<string, unknown>>;
  const missing = everyLegacy.flatMap((resource) => resource.methods
    .filter((method) => typeof venti[resource.name]?.[method.name] !== 'function')
    .map((method) => `${resource.name}.${method.name}`));

  assert.deepEqual(missing, DROPPED);
});

test('the one 1.x method the document does not describe is still there, untyped', () => {
  const undocumented = operations.filter((operation) => operation.undocumented).map(({ resource, name }) => `${resource}.${name}`);

  assert.deepEqual(undocumented, ['invoices.pay']);
});

test('every 1.x method calls the path it called in 1.x', async () => {
  for (const resource of legacy) {
    for (const method of resource.methods) {
      const { venti, sent } = client({ body: { object: 'list', data: [], has_more: false } });
      const call = (venti as unknown as Record<string, Record<string, (...args: unknown[]) => PromiseLike<unknown>>>)[resource.name]?.[method.name];
      const args = method.path.includes('[0]') ? ['id_1', {}] : [{}];
      await call?.call((venti as unknown as Record<string, unknown>)[resource.name], ...args);

      assert.equal(sent[0]?.method, method.method.toUpperCase(), `${resource.name}.${method.name}`);
      assert.equal(new URL(sent[0].url).pathname, `/v1/${method.path.replace('[0]', 'id_1')}`, `${resource.name}.${method.name}`);
    }
  }
});

test('a read sends its parameters in the query string', async () => {
  const { venti, sent } = client({ body: { id: 'chk_1', object: 'checkout' } });

  const checkout = await venti.checkouts.retrieve('chk_1', { expand: ['customer'] });

  assert.equal(checkout.id, 'chk_1');
  assert.equal(sent[0]?.method, 'GET');
  assert.equal(sent[0].url, 'https://api.ventipay.com/v1/checkouts/chk_1?expand%5B%5D=customer');
  assert.equal(sent[0].body, undefined);
});

test('a create sends its parameters as the body', async () => {
  const { venti, sent } = client({ body: { id: 'chk_1', object: 'checkout' } });
  const params = { currency: 'clp' as const, items: [{ name: 'Pedido #1042', unit_price: 19990, quantity: 1 }] };

  await venti.checkouts.create(params, { idempotencyKey: 'pedido-1042' });

  assert.equal(sent[0]?.method, 'POST');
  assert.equal(sent[0].url, 'https://api.ventipay.com/v1/checkouts');
  assert.deepEqual(sent[0].body, params);
  assert.equal(sent[0].headers['idempotency-key'], 'pedido-1042');
});

test('a write puts what the API reads from the query there, and the rest in the body', async () => {
  const { venti, sent } = client({ body: { id: 'inv_1', object: 'invoice' } }, { body: { id: 'sub_1', object: 'subscription' } });

  await venti.invoices.authorize('inv_1', { payment_method_id: 'pm_1', expand: ['customer'] });
  assert.equal(sent[0]?.url, 'https://api.ventipay.com/v1/invoices/inv_1/authorize?expand%5B%5D=customer');
  assert.deepEqual(sent[0].body, { payment_method_id: 'pm_1' });

  await venti.subscriptions.suspend('sub_1', { expand: ['customer'] });
  assert.equal(sent[1]?.url, 'https://api.ventipay.com/v1/subscriptions/sub_1/suspend?expand%5B%5D=customer');
  assert.equal(sent[1].body, undefined);
});

test('a write whose reference names no body still sends as the body what is not for the query, as 1.x did', async () => {
  const { venti, sent } = client({ body: { id: 'sub_1', object: 'subscription' } });

  await venti.subscriptions.suspend('sub_1', { expand: ['customer'], reason: 'fraud' } as { expand: string[] });

  assert.equal(sent[0]?.url, 'https://api.ventipay.com/v1/subscriptions/sub_1/suspend?expand%5B%5D=customer');
  assert.deepEqual(sent[0].body, { reason: 'fraud' });
});

test('a delete sends in the body what the API reads from the body', async () => {
  const { venti, sent } = client({ body: { id: 'sub_1', object: 'subscription' } }, { body: { id: 'wh_1', object: 'webhook' } });

  await venti.subscriptions.cancel('sub_1', { cancel_at: '2027-01-31', expand: ['customer'] });
  assert.equal(sent[0]?.method, 'DELETE');
  assert.equal(sent[0].url, 'https://api.ventipay.com/v1/subscriptions/sub_1?expand%5B%5D=customer');
  assert.deepEqual(sent[0].body, { cancel_at: '2027-01-31' });

  await venti.webhooks.del('wh_1');
  assert.equal(sent[1]?.url, 'https://api.ventipay.com/v1/webhooks/wh_1');
  assert.equal(sent[1].body, undefined);
});

test('a null the API gives a meaning to is sent, not left out: it reverts a scheduled cancellation', async () => {
  const { venti, sent } = client({ body: { id: 'sub_1', object: 'subscription' } });

  await venti.subscriptions.cancel('sub_1', { cancel_at: null });

  assert.deepEqual(sent[0]?.body, { cancel_at: null });
});

test('an upload goes as the form it is, for fetch to write as multipart', async () => {
  const { venti, sent } = client({ body: { object: 'dispute' } });
  const form = new FormData();
  form.append('files', new Blob(['%PDF-1.7']), 'boleta.pdf');

  await venti.disputes.uploadEvidence('dp_1', form);

  assert.equal(sent[0]?.url, 'https://api.ventipay.com/v1/disputes/dp_1/upload');
  assert.equal(sent[0].body, form);
  assert.equal(sent[0].headers['content-type'], undefined);
  assert.match(String(sent[0].headers['idempotency-key']), /^[0-9a-f-]{36}$/);
});

test('a list is a page when awaited and every item when iterated', async () => {
  const page = (ids: string[], more: boolean) => ({ body: { object: 'list', data: ids.map((id) => ({ id })), has_more: more } });
  const { venti, sent } = client(page(['cus_1', 'cus_2'], true), page(['cus_3'], false));

  const customers = venti.customers.list({ limit: 2 });
  assert.ok(customers instanceof ListPromise);
  assert.equal((await customers).data.length, 2);

  const ids: string[] = [];
  for await (const customer of customers) {
    ids.push(customer.id);
  }
  assert.deepEqual(ids, ['cus_1', 'cus_2', 'cus_3']);
  assert.equal(sent.length, 2);
});

test('an id is escaped before it goes into the path', async () => {
  const { venti, sent } = client({ body: {} });

  await venti.payments.retrieve('pay_1/../../customers');

  assert.equal(new URL(String(sent[0]?.url)).pathname, '/v1/payments/pay_1%2F..%2F..%2Fcustomers');
});

test('an id that would ask for something else is refused before any request: the call rejects like any other', async () => {
  const { venti, sent } = client();

  // Empty, the path is the list's. A dot or two are resolved away by the URL, to the list or to another resource.
  await assert.rejects(venti.checkouts.retrieve(''), /An id is required/);
  await assert.rejects(venti.checkouts.cancel(undefined as unknown as string), /An id is required/);
  await assert.rejects(venti.checkouts.retrieve('.'), /"\." is not an id/);
  await assert.rejects(venti.payments.refund('..', { amount: 5000 }), /"\.\." is not an id/);
  await assert.rejects(venti.customers.listPaymentMethods('..').then(), /"\.\." is not an id/);
  await assert.rejects(venti.customers.listPaymentMethods('').toArray({ limit: 5 }), /An id is required/);
  assert.equal(sent.length, 0);

  // A mistake in one call of several is that call's, and the others are answered.
  const settled = await Promise.allSettled([venti.checkouts.retrieve('')]);
  assert.equal(settled[0].status, 'rejected');
});

test('options are always the last argument, with or without parameters', async () => {
  const { venti, sent } = client({ body: {} }, { body: {} });

  await venti.customers.retrieve('cus_1', {}, { headers: { 'X-Test': 'a' } });
  await venti.customers.retrieve('cus_1', undefined, { headers: { 'X-Test': 'b' } });

  assert.deepEqual(sent.map((request) => request.headers['x-test']), ['a', 'b']);
});

test('the webhooks resource and the webhook helpers live on the same property', async () => {
  const { venti, sent } = client({ body: { object: 'list', data: [], has_more: false } });

  await venti.webhooks.list();
  assert.equal(new URL(String(sent[0]?.url)).pathname, '/v1/webhooks');

  const body = JSON.stringify({ id: 'evt_1', type: 'checkout.paid', live: false, data: {} });
  const event = venti.webhooks.constructEvent(body, webhooks.generateTestHeader(body, 'whsec_test'), 'whsec_test');
  assert.equal(event.id, 'evt_1');
});

test('no operation of the webhooks resource takes the name of a helper it shares the property with', () => {
  const clashes = Object.keys(webhooks).filter((helper) => helper in Webhooks.prototype);

  assert.deepEqual(clashes, [], 'name the operation in OVERRIDES of scripts/generate.mjs');
});

test('a metadata filter goes into the query string the way the API reads it', async () => {
  const { venti, sent } = client({ body: { object: 'list', data: [], has_more: false } });

  await venti.invoices.list({ metadata: { order_id: '1042' } });

  assert.equal(sent[0]?.url, 'https://api.ventipay.com/v1/invoices?metadata%5Border_id%5D=1042');
});
