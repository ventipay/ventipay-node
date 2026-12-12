import assert from 'node:assert/strict';
import { test } from 'node:test';

import { APIClient, ListPromise } from '../src/index.ts';
import { scriptedFetch } from './helpers.ts';

interface Customer { id: string }

const page = (ids: string[], more: boolean, cursor?: string) => ({
  body: {
    object: 'list',
    data: ids.map((id) => ({ id })),
    has_more: more,
    ...(cursor ? { next_cursor: cursor } : {}),
  },
});

const list = (fetch: ReturnType<typeof scriptedFetch>['fetch'], query = {}) => new ListPromise<Customer>(
  new APIClient('key_test', { fetch }),
  '/customers',
  query,
);

test('awaiting a list gives its first page, with one request however often it is awaited', async () => {
  const { fetch, sent } = scriptedFetch(page(['cus_1', 'cus_2'], true, 'cur_a'));
  const customers = list(fetch, { limit: 2, expand: ['level'] });

  const first = await customers;
  const again = await customers;

  assert.deepEqual(first.data.map((customer) => customer.id), ['cus_1', 'cus_2']);
  assert.equal(first.has_more, true);
  assert.equal(first.lastResponse.status, 200);
  assert.equal(again, first);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.url, 'https://api.ventipay.com/v1/customers?limit=2&expand%5B%5D=level');
});

test('iterating walks every page, following the cursor the API returns and keeping the filters', async () => {
  const { fetch, sent } = scriptedFetch(
    page(['cus_1', 'cus_2'], true, 'cur_a'),
    page(['cus_3', 'cus_4'], true, 'cur_b'),
    page(['cus_5'], false),
  );

  const ids: string[] = [];
  for await (const customer of list(fetch, { limit: 2, country: 'cl' })) {
    ids.push(customer.id);
  }

  assert.deepEqual(ids, ['cus_1', 'cus_2', 'cus_3', 'cus_4', 'cus_5']);
  assert.deepEqual(sent.map((request) => new URL(request.url).search), [
    '?limit=2&country=cl',
    '?limit=2&country=cl&starting_after=cur_a',
    '?limit=2&country=cl&starting_after=cur_b',
  ]);
});

test('a list started with ending_before is walked backward, away from the cursor', async () => {
  // A backward page always says has_more (there is a way forward: where the
  // caller came from); has_previous and previous_cursor are its own direction.
  const backward = (ids: string[], previous: boolean, cursor?: string) => ({
    body: {
      object: 'list',
      data: ids.map((id) => ({ id })),
      has_more: true,
      has_previous: previous,
      ...(cursor ? { previous_cursor: cursor } : {}),
    },
  });
  const { fetch, sent } = scriptedFetch(
    backward(['cus_48', 'cus_49'], true, 'cur_48'),
    backward(['cus_46', 'cus_47'], true),
    backward(['cus_45'], false),
  );

  const ids = (await list(fetch, { limit: 2, ending_before: 'cus_50' }).toArray({ limit: 100 })).map((customer) => customer.id);

  assert.deepEqual(ids, ['cus_49', 'cus_48', 'cus_47', 'cus_46', 'cus_45']);
  assert.deepEqual(sent.map((request) => new URL(request.url).search), [
    '?limit=2&ending_before=cus_50',
    '?limit=2&ending_before=cur_48',
    '?limit=2&ending_before=cus_46',
  ]);
});

test('without a cursor the next page starts after the last id', async () => {
  const { fetch, sent } = scriptedFetch(page(['cus_1', 'cus_2'], true), page(['cus_3'], false));

  assert.equal((await list(fetch).toArray({ limit: 10 })).length, 3);
  assert.equal(new URL(String(sent[1]?.url)).searchParams.get('starting_after'), 'cus_2');
});

test('toArray stops at its limit and asks for no page it does not need', async () => {
  const { fetch, sent } = scriptedFetch(page(['cus_1', 'cus_2'], true, 'cur_a'), page(['cus_3', 'cus_4'], true, 'cur_b'));

  const customers = await list(fetch).toArray({ limit: 3 });

  assert.deepEqual(customers.map((customer) => customer.id), ['cus_1', 'cus_2', 'cus_3']);
  assert.equal(sent.length, 2);
  assert.deepEqual(await list(scriptedFetch().fetch).toArray({ limit: 0 }), []);
});

test('toArray asks for pages as large as its limit allows when the list has no page size of its own', async () => {
  const small = scriptedFetch(page(['cus_1'], false));
  await list(small.fetch).toArray({ limit: 50 });
  assert.equal(new URL(String(small.sent[0]?.url)).searchParams.get('limit'), '50');

  const large = scriptedFetch(page(['cus_1'], false));
  await list(large.fetch, { country: 'cl' }).toArray({ limit: 1000 });
  assert.equal(new URL(String(large.sent[0]?.url)).search, '?country=cl&limit=200');

  const own = scriptedFetch(page(['cus_1'], false));
  await list(own.fetch, { limit: 5 }).toArray({ limit: 1000 });
  assert.equal(new URL(String(own.sent[0]?.url)).searchParams.get('limit'), '5');
});

test('toArray refuses to run without a limit', async () => {
  const unbounded = list(scriptedFetch().fetch) as unknown as { toArray: (options?: unknown) => Promise<unknown> };

  await assert.rejects(unbounded.toArray(), /needs a limit/);
  await assert.rejects(unbounded.toArray({ limit: Number.NaN }), /needs a limit/);
});

test('a page that claims more but is empty ends the walk instead of looping', async () => {
  const { fetch, sent } = scriptedFetch(page([], true));

  assert.deepEqual(await list(fetch).toArray({ limit: 10 }), []);
  assert.equal(sent.length, 1);
});

test('a failed list rejects where it is awaited and where it is iterated', async () => {
  const failing = () => scriptedFetch({ status: 401, body: { error: { type: 'authentication_error' } } }).fetch;

  await assert.rejects(Promise.resolve(list(failing())), { name: 'VentiPayAuthError' });
  await assert.rejects(list(failing()).toArray({ limit: 1 }), { name: 'VentiPayAuthError' });
  assert.equal(await list(failing()).catch((error: unknown) => (error as Error).name), 'VentiPayAuthError');
});
