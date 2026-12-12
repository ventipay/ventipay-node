import { test } from 'node:test';

import { VentiPay } from '../src/index.ts';
import type { Checkout, Customer, WebhookEvent, WithResponse } from '../src/index.ts';

/**
 * Checked by the compiler (`yarn typecheck`), not at run time: the generated
 * types say what the API takes and returns, and these lines stop compiling if
 * they stop saying it.
 */
const never = false as boolean;

// Compiles only when the value has the type it is checked against.
const check = <T>(value: T): T => value;

test('the generated types describe parameters and answers', async () => {
  if (!never) {
    return;
  }
  const venti = new VentiPay('key_test');

  const checkout = await venti.checkouts.create({ currency: 'clp', items: [{ unit_price: 1000, quantity: 1 }] });
  check<WithResponse<Checkout>>(checkout);
  check<number>(checkout.amount);
  check<string | undefined>(checkout.lastResponse.requestId);

  // @ts-expect-error currency and items are required
  await venti.checkouts.create({});
  // @ts-expect-error currency is one of the documented codes
  await venti.checkouts.create({ currency: 'usd', items: [] });
  // @ts-expect-error an id is a string
  await venti.checkouts.retrieve(42);
  // @ts-expect-error unknown parameters are refused
  await venti.checkouts.retrieve('chk_1', { expnad: ['customer'] });

  // A set of key-value pairs is an object, in a write and in a list filter alike.
  await venti.checkouts.create({ currency: 'clp', items: [{ unit_price: 1000, quantity: 1 }], metadata: { order_id: '1042' } });
  await venti.invoices.list({ metadata: { order_id: '1042' } });
  // @ts-expect-error metadata is not JSON text
  await venti.customers.update('cus_1', { metadata: '{"order_id":"1042"}' });

  const page = await venti.customers.list({ limit: 10 });
  check<Customer | undefined>(page.data[0]);
  for await (const customer of venti.customers.list()) {
    check<string>(customer.id);
  }

  // A delivery says which mode it is from, and is not the whole `Event` object.
  const event: WebhookEvent = venti.webhooks.constructEvent('{}', 't=1,v1=00', 'whsec_test');
  check<boolean>(event.live);
  // @ts-expect-error a delivery has no `object` key
  check<unknown>(event.object);

  // A relation that is only there when expanded may be missing or null.
  const expanded = await venti.checkouts.retrieve('chk_1', { expand: ['customer'] });
  check<string | null | undefined>(expanded.customer?.email);
});
