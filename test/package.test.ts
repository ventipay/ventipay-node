import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { before, test } from 'node:test';

import * as library from '../src/index.ts';

const root = new URL('..', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')) as { version: string };

// The built package, loaded by name the way an application would.
const run = (flags: string[], code: string): string => execFileSync(process.execPath, [...flags, '-e', code], { cwd: root, encoding: 'utf8' }).trim();

before(() => {
  execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: root, stdio: 'ignore' });
});

test('the version the client announces is the one of the package', () => {
  assert.equal(library.VERSION, manifest.version);
});

test('the public exports are the client, the errors and the helpers, and nothing internal', () => {
  assert.deepEqual(Object.keys(library).sort(), [
    'APIClient',
    'ListPromise',
    'VERSION',
    'VentiPay',
    'VentiPayAuthError',
    'VentiPayChargeError',
    'VentiPayConnectionError',
    'VentiPayError',
    'VentiPayIdempotencyError',
    'VentiPayInvalidError',
    'VentiPayNotFoundError',
    'VentiPayRateLimitError',
    'VentiPayRequestError',
    'VentiPaySignatureVerificationError',
    'VentiPayTimeoutError',
    'VentiPayUnknownError',
    'default',
    'webhooks',
  ]);
});

test('require gives a client called plainly, as in 1.x, or with new', () => {
  const output = run([], `
    const ventipay = require('@ventipay/ventipay');
    const called = ventipay('key_test', { maxRetries: 0 });
    const constructed = new ventipay('key_test');
    const viaDefault = new ventipay.default('key_test');
    console.log([
      called instanceof ventipay.VentiPay, called.maxRetries, constructed instanceof ventipay.VentiPay,
      viaDefault instanceof ventipay.VentiPay, ventipay.__esModule, typeof ventipay.webhooks.constructEvent,
      new ventipay.VentiPayChargeError().name,
    ].join(' '));
  `);

  assert.equal(output, 'true 0 true true true function VentiPayChargeError');
});

test('import gives the class as the default export, with the named exports beside it', () => {
  const output = run(['--input-type=module'], `
    import VentiPay, { VentiPayError, VERSION, webhooks } from '@ventipay/ventipay';
    const venti = new VentiPay('key_test');
    console.log([venti.baseUrl, VERSION, typeof webhooks.verifySignature, new VentiPayError() instanceof Error].join(' '));
  `);

  assert.equal(output, `https://api.ventipay.com/v1 ${manifest.version} function true`);
});
