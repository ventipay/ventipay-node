/**
 * Builds the package twice from the same sources: ES modules in dist/esm and
 * CommonJS in dist/cjs, each with its type declarations.
 *
 * dist/cjs/entry.cjs is what `require('@ventipay/ventipay')` returns: every
 * export, on a function that creates a client, so the 1.x form
 * `require('@ventipay/ventipay')('key_...')` keeps working.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import ts from 'typescript';

const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');

rmSync('dist', { recursive: true, force: true });
for (const project of ['tsconfig.esm.json', 'tsconfig.cjs.json']) {
  execFileSync(process.execPath, [tsc, '-p', project], { stdio: 'inherit' });
}

// The compiler rewrites `./client.ts` to `./client.js` in the code it emits and
// leaves the declarations as written. They get the same specifiers here, so
// they name files the package has, for any compiler that reads them.
for (const file of readdirSync('dist', { recursive: true }).filter((name) => name.endsWith('.d.ts'))) {
  const declarations = readFileSync(`dist/${file}`, 'utf8');
  writeFileSync(`dist/${file}`, declarations.replace(/(\bfrom '\.{1,2}\/[^']+)\.ts'/g, '$1.js\''));
}

// The package is "type": "module"; this marks the CommonJS build as what it is.
writeFileSync('dist/cjs/package.json', `${JSON.stringify({ type: 'commonjs' }, null, 2)}\n`);
// A function, not a class or an arrow: it has to work called plainly, as 1.x
// allowed, and with `new`, and a function that returns an object does both.
writeFileSync('dist/cjs/entry.cjs', `'use strict';

const lib = require('./index.js');

function VentiPay(apiKey, options) {
  // Built for whoever asked: a class that extends what \`require\` returned gets an instance of its own.
  return Reflect.construct(lib.VentiPay, [apiKey, options], new.target ?? VentiPay);
}
// A client made either way is an instance of what \`require\` returned, as in 1.x.
VentiPay.prototype = lib.VentiPay.prototype;

module.exports = Object.assign(VentiPay, lib, { default: lib.VentiPay });
// So a default import compiled to CommonJS finds the class under \`default\`.
Object.defineProperty(module.exports, '__esModule', { value: true });
`);
// Its types: the same function-and-constructor, carrying every export as a
// property, plus a namespace of the exported types so that a CommonJS
// TypeScript file can write \`ventipay.ClientOptions\` or import them by name.
const typeAliases = () => {
  const declarations = 'dist/cjs/index.d.ts';
  const program = ts.createProgram([declarations], { skipLibCheck: true, types: [] });
  const checker = program.getTypeChecker();
  const moduleSymbol = checker.getSymbolAtLocation(program.getSourceFile(declarations));
  return checker.getExportsOfModule(moduleSymbol).flatMap((exported) => {
    const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
    if (exported.getName() === 'default' || !(symbol.flags & ts.SymbolFlags.Type)) {
      return [];
    }
    const parameters = (symbol.declarations?.[0]?.typeParameters ?? []).map((parameter) => parameter.name.text);
    const generics = parameters.length > 0 ? `<${parameters.join(', ')}>` : '';
    return [`  export type ${exported.getName()}${generics} = lib.${exported.getName()}${generics};`];
  });
};

writeFileSync('dist/cjs/entry.d.cts', `import * as lib from './index.js';

declare namespace VentiPay {
${typeAliases().join('\n')}
}

type Library = typeof lib;

// An interface and not an intersection: \`import * as ventipay\` only keeps the
// named exports of a type it can list the members of.
interface Entry extends Library {
  (apiKey: string, options?: lib.ClientOptions): lib.VentiPay;
  new (apiKey: string, options?: lib.ClientOptions): lib.VentiPay;
}

declare const VentiPay: Entry;

export = VentiPay;
`);

console.log('Built dist/esm and dist/cjs');
