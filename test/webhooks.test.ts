import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';

import { VentiPaySignatureVerificationError, VentiPay, webhooks } from '../src/index.ts';

const SECRET = 'whsec_test_secret';
const NOW = 1_795_700_000;
// What a delivery carries: the event's id, type and mode, and the object it is about.
const BODY = JSON.stringify({ id: 'evt_1', type: 'checkout.paid', live: true, data: { id: 'chk_1', note: 'Café ñandú' } });

// Signed the way the API does it: HMAC-SHA256 of "<t>.<body>", hex.
const sign = (body: string, secret = SECRET, timestamp = NOW): string => `t=${timestamp},v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;

test('a delivery signed with the endpoint secret gives its event', () => {
  const event = webhooks.constructEvent(BODY, sign(BODY), SECRET, { now: NOW });

  assert.equal(event.id, 'evt_1');
  assert.equal(event.type, 'checkout.paid');
  assert.equal(event.live, true);
  assert.deepEqual(event.data, { id: 'chk_1', note: 'Café ñandú' });
});

test('the raw body may arrive as bytes, and the header as a one-item list', () => {
  const event = webhooks.constructEvent(Buffer.from(BODY, 'utf8'), [sign(BODY)], SECRET, { now: NOW });

  assert.equal(event.id, 'evt_1');
});

test('a changed body, another secret or a made-up signature is refused', () => {
  const refused = (payload: string, header: string, secret = SECRET): void => {
    assert.throws(() => webhooks.constructEvent(payload, header, secret, { now: NOW }), VentiPaySignatureVerificationError);
  };

  refused(BODY.replace('chk_1', 'chk_2'), sign(BODY));
  refused(BODY, sign(BODY, 'whsec_other'));
  refused(BODY, sign(BODY), 'whsec_other');
  refused(BODY, `t=${NOW},v1=${'0'.repeat(64)}`);
  refused(BODY, `t=${NOW},v1=not-hex`);
  // The same signature under another timestamp does not verify: the timestamp is signed too.
  refused(BODY, sign(BODY).replace(`t=${NOW}`, `t=${NOW + 1}`));
});

test('a delivery older than the tolerance is refused, unless the check is turned off', () => {
  const header = sign(BODY, SECRET, NOW - 301);

  assert.throws(() => webhooks.verifySignature(BODY, header, SECRET, { now: NOW }), /older than the tolerance/);
  webhooks.verifySignature(BODY, header, SECRET, { now: NOW, tolerance: 600 });
  webhooks.verifySignature(BODY, header, SECRET, { now: NOW, tolerance: 0 });
  webhooks.verifySignature(BODY, sign(BODY, SECRET, NOW - 299), SECRET, { now: NOW });
});

test('only a tolerance of 0 turns the age check off: a negative one or one that is not a number is a mistake', () => {
  const header = sign(BODY, SECRET, NOW - 99_999);

  assert.throws(() => webhooks.verifySignature(BODY, header, SECRET, { now: NOW, tolerance: -1 }), /tolerance must be/);
  assert.throws(() => webhooks.verifySignature(BODY, header, SECRET, { now: NOW, tolerance: Number.NaN }), /tolerance must be/);
});

test('a missing or malformed header, a missing secret and a parsed body each say what is wrong', () => {
  assert.throws(() => webhooks.verifySignature(BODY, undefined, SECRET), /header is missing/);
  assert.throws(() => webhooks.verifySignature(BODY, '', SECRET), /header is missing/);
  assert.throws(() => webhooks.verifySignature(BODY, 'v1=abc', SECRET), /malformed/);
  assert.throws(() => webhooks.verifySignature(BODY, `t=${NOW}`, SECRET), /malformed/);
  assert.throws(() => webhooks.verifySignature(BODY, sign(BODY), ''), /secret is required/);
  const parsed: unknown = JSON.parse(BODY);
  assert.throws(
    () => webhooks.verifySignature(parsed as string, sign(BODY), SECRET, { now: NOW }),
    /raw request body/,
  );
});

test('any of several signatures in the header may match, as during a secret rotation', () => {
  const [timestamp = '', current = ''] = sign(BODY).split(',');
  const header = `${timestamp},v1=${'a'.repeat(64)},${current}`;

  webhooks.verifySignature(BODY, header, SECRET, { now: NOW });
});

test('generateTestHeader signs the way Venti does, and the client exposes the same helpers', () => {
  assert.equal(webhooks.generateTestHeader(BODY, SECRET, NOW), sign(BODY));

  const venti = new VentiPay('key_test');
  assert.equal(venti.webhooks.constructEvent(BODY, webhooks.generateTestHeader(BODY, SECRET), SECRET).id, 'evt_1');
  assert.equal(VentiPay.webhooks, webhooks);
});
