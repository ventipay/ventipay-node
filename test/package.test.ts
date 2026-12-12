import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

import * as library from '../src/index.ts';

const root = new URL('..', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')) as { version: string };

// The built package, loaded by name the way an application would.
const run = (flags: string[], code: string): string => execFileSync(process.execPath, [...flags, '-e', code], { cwd: root, encoding: 'utf8' }).trim();

// A project that has the package installed, to compile against it the way an application does.
const project = mkdtempSync(join(tmpdir(), 'ventipay-node-'));

// What the compiler says about `source`, written as `file`, under one way of finding the package's types.
const compile = (file: string, source: string, options: ts.CompilerOptions): string[] => {
  writeFileSync(join(project, file), source);
  const program = ts.createProgram([join(project, file)], {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    typeRoots: [fileURLToPath(new URL('node_modules/@types', root))],
    types: ['node'],
    ...options,
  });
  return ts.getPreEmitDiagnostics(program).map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, ' '));
};

before(() => {
  execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: root, stdio: 'ignore' });
  mkdirSync(join(project, 'node_modules/@ventipay'), { recursive: true });
  symlinkSync(fileURLToPath(root), join(project, 'node_modules/@ventipay/ventipay'), 'dir');
});

after(() => {
  rmSync(project, { recursive: true, force: true });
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
      new ventipay.VentiPayChargeError().name, called instanceof ventipay, constructed instanceof ventipay,
    ].join(' '));
  `);

  assert.equal(output, 'true 0 true true true function VentiPayChargeError true true');
});

test('a class that extends what require gives is a client with its own methods', () => {
  const output = run([], `
    const ventipay = require('@ventipay/ventipay');
    class Venti extends ventipay {
      account() { return typeof this.checkouts.create; }
    }
    const venti = new Venti('key_test', { maxRetries: 1 });
    console.log([venti instanceof Venti, venti instanceof ventipay.VentiPay, venti.account(), venti.maxRetries].join(' '));
  `);

  assert.equal(output, 'true true function 1');
});

test('the built package works with nothing but itself', () => {
  assert.match(execFileSync(process.execPath, ['scripts/smoke.mjs'], { cwd: root, encoding: 'utf8' }), /^The built package works/);
});

test('import gives the class as the default export, with the named exports beside it', () => {
  const output = run(['--input-type=module'], `
    import VentiPay, { VentiPayError, VERSION, webhooks } from '@ventipay/ventipay';
    const venti = new VentiPay('key_test');
    console.log([venti.baseUrl, VERSION, typeof webhooks.verifySignature, new VentiPayError() instanceof Error].join(' '));
  `);

  assert.equal(output, `https://api.ventipay.com/v1 ${manifest.version} function true`);
});

const COMMONJS_CONSUMER = `
  import ventipay = require('@ventipay/ventipay');

  const options: ventipay.ClientOptions = { maxRetries: 0 };
  const called: ventipay.VentiPay = ventipay('key_test', options);
  const constructed: ventipay.VentiPay = new ventipay('key_test');
  export const amount = called.checkouts.retrieve('chk_1').then((checkout: ventipay.Checkout) => checkout.amount);
  export const event: ventipay.WebhookEvent = constructed.webhooks.constructEvent('{}', 't=1,v1=00', 'whsec_test');
  export const isDeclined = (error: unknown): boolean => error instanceof ventipay.VentiPayChargeError;
`;

// The named exports read off the whole module, which older code and some compilers' output do.
const NAMESPACE_CONSUMER = `
  import * as ventipay from '@ventipay/ventipay';

  const venti: ventipay.VentiPay = new ventipay.VentiPay('key_test');
  export const isDeclined = (error: unknown): boolean => error instanceof ventipay.VentiPayChargeError;
  export const event: ventipay.WebhookEvent = venti.webhooks.constructEvent('{}', 't=1,v1=00', 'whsec_test');
`;

const MODULE_CONSUMER = `
  import VentiPay, { VentiPayChargeError, webhooks } from '@ventipay/ventipay';
  import type { Checkout, ClientOptions, WebhookEvent } from '@ventipay/ventipay';

  const options: ClientOptions = { maxRetries: 0 };
  const venti = new VentiPay('key_test', options);
  export const amount = venti.checkouts.retrieve('chk_1').then((checkout: Checkout) => checkout.amount);
  export const event: WebhookEvent = webhooks.constructEvent('{}', 't=1,v1=00', 'whsec_test');
  export const isDeclined = (error: unknown): boolean => error instanceof VentiPayChargeError;
`;

test('a TypeScript project finds the types whichever way it resolves modules', () => {
  // The resolution older CommonJS projects use reads the package's top-level "types".
  assert.deepEqual(compile('node10.ts', COMMONJS_CONSUMER, { module: ts.ModuleKind.CommonJS, moduleResolution: ts.ModuleResolutionKind.Node10 }), []);
  assert.deepEqual(compile('node16.cts', COMMONJS_CONSUMER, { module: ts.ModuleKind.Node16 }), []);
  assert.deepEqual(compile('node16.mts', MODULE_CONSUMER, { module: ts.ModuleKind.Node16 }), []);
  assert.deepEqual(compile('bundler.ts', MODULE_CONSUMER, { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler }), []);

  const node10 = { module: ts.ModuleKind.CommonJS, moduleResolution: ts.ModuleResolutionKind.Node10 };
  assert.deepEqual(compile('namespace-node10.ts', NAMESPACE_CONSUMER, { ...node10, esModuleInterop: true }), []);
  assert.deepEqual(compile('namespace-node16.cts', NAMESPACE_CONSUMER, { module: ts.ModuleKind.Node16 }), []);
  assert.deepEqual(compile('namespace-node16.mts', NAMESPACE_CONSUMER, { module: ts.ModuleKind.Node16 }), []);

  // And a mistake is still one: the types are really there, not \`any\`.
  assert.match(String(compile('mistake.mts', `${MODULE_CONSUMER}\n  void venti.checkouts.retrieve(42);`, { module: ts.ModuleKind.Node16 })), /number.*not assignable.*string/);
});

test('the declarations name files the package has', () => {
  const declarations = (readdirSync(new URL('dist', root), { recursive: true }) as string[]).filter((file) => file.endsWith('.d.ts'));

  assert.ok(declarations.length > 0);
  for (const file of declarations) {
    assert.doesNotMatch(readFileSync(new URL(`dist/${file}`, root), 'utf8'), /from '[^']+\.ts'/, file);
  }
});
