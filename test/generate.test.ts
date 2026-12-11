import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { generate } from '../scripts/generate.mjs';

/**
 * The generator reads a few shapes of an OpenAPI document, the ones the API's
 * own uses. On any other it stops: generating on would give a method with the
 * wrong parameters, or one that sends them to the wrong place.
 */
interface Operation {
  'x-venti-session'?: string;
  parameters?: Record<string, unknown>[];
  requestBody?: unknown;
  responses: Record<string, unknown>;
  security?: Record<string, string[]>[];
}
interface Spec { paths: Record<string, Record<string, Operation> & { parameters?: unknown[] }> }

const document = readFileSync(new URL('../openapi/venti.json', import.meta.url), 'utf8');

// The generation of the document after one change to it.
const generateWith = (change: (spec: Spec) => void): ReturnType<typeof generate> => {
  const spec = JSON.parse(document) as Spec;
  change(spec);
  return generate(spec);
};
const operationOf = (spec: Spec, route: string, method: string): Operation => {
  const operation = spec.paths[route]?.[method];
  assert.ok(operation, `${method} ${route} is not in the document`);
  return operation;
};
const jsonBody = (schema: unknown): unknown => ({ content: { 'application/json': { schema } } });

test('the document as it is published generates', () => {
  assert.ok(generateWith(() => { /* unchanged */ }).operations.length > 0);
});

test('a credential the client does not hold stops the generation', () => {
  assert.throws(() => generateWith((spec) => {
    operationOf(spec, '/checkouts', 'post').security = [{ OAuth2: [] }];
  }), /POST \/checkouts asks for OAuth2, which is not a credential the client sends/);
});

test('a parameter the generator would drop stops the generation', () => {
  assert.throws(() => generateWith((spec) => {
    const item = spec.paths['/checkouts/{id}'];
    assert.ok(item);
    item.parameters = [{ name: 'id', in: 'path', required: true }];
  }), /parameters declared on the path/);

  assert.throws(() => generateWith((spec) => {
    operationOf(spec, '/checkouts', 'get').parameters?.push({ $ref: '#/components/parameters/Limit' });
  }), /GET \/checkouts has a parameter given by reference/);

  assert.throws(() => generateWith((spec) => {
    operationOf(spec, '/checkouts', 'get').parameters?.push({ name: 'Venti-Version', in: 'header' });
  }), /neither in the path nor in the query/);

  assert.throws(() => generateWith((spec) => {
    operationOf(spec, '/disputes/{id}/upload', 'post').parameters?.push({ name: 'expand', in: 'query' });
  }), /POST \/disputes\/\{id\}\/upload has query parameters next to a multipart body/);
});

test('a path the generator would skip, or could not put an id in, stops the generation', () => {
  assert.throws(() => generateWith((spec) => {
    spec.paths['/checkouts'] = { $ref: '#/components/pathItems/Checkouts' } as unknown as Spec['paths'][string];
  }), /\/checkouts is given by reference/);

  assert.throws(() => generateWith((spec) => {
    spec.paths['/customers/{customer_id}/payment_methods/{id}'] = { get: operationOf(spec, '/payment_methods/{id}', 'get') };
  }), /only a single \{id\} path parameter is supported/);
});

test('an answer the generator cannot type stops the generation', () => {
  assert.throws(() => generateWith((spec) => {
    const operation = operationOf(spec, '/checkouts', 'post');
    operation.responses = { 201: operation.responses['200'] };
  }), /POST \/checkouts has an answer that is not a named schema under 200/);

  assert.throws(() => generateWith((spec) => {
    operationOf(spec, '/checkouts', 'post').responses['200'] = { $ref: '#/components/responses/Checkout' };
  }), /an answer that is not a named schema under 200/);

  // A list is walked page by page with GET: answered by anything else, it would be asked for the wrong way.
  assert.throws(() => generateWith((spec) => {
    spec.paths['/customers/search'] = { post: { responses: operationOf(spec, '/customers', 'get').responses } };
  }), /POST \/customers\/search has a list for an answer without being a GET/);
});

test('a body the generator would not send, or would send wrong, stops the generation', () => {
  assert.throws(() => generateWith((spec) => {
    operationOf(spec, '/checkouts', 'post').requestBody = { $ref: '#/components/requestBodies/Checkout' };
  }), /a request body given by reference/);

  assert.throws(() => generateWith((spec) => {
    operationOf(spec, '/checkouts', 'post').requestBody = jsonBody({ $ref: '#/components/schemas/Checkout' });
  }), /not an object with its properties written out/);

  assert.throws(() => generateWith((spec) => {
    operationOf(spec, '/checkouts', 'post').requestBody = { content: { 'text/csv': { schema: { type: 'string' } } } };
  }), /neither application\/json nor multipart\/form-data/);

  assert.throws(() => generateWith((spec) => {
    operationOf(spec, '/checkouts', 'get').requestBody = jsonBody({ type: 'object', properties: { status: { type: 'string' } } });
  }), /GET \/checkouts has a body on a GET/);

  assert.throws(() => generateWith((spec) => {
    operationOf(spec, '/subscriptions/{id}', 'delete').requestBody = jsonBody({ type: 'object', properties: { expand: { type: 'array' } } });
  }), /expand both in the query and in the body/);
});

test('the 1.x methods that asked for a session stay out whether or not the document describes them', () => {
  const marked = generateWith(() => { /* unchanged */ });
  const unmarked = generateWith((spec) => {
    for (const item of Object.values(spec.paths)) {
      for (const [method, operation] of Object.entries(item)) {
        if (!Array.isArray(operation) && operation['x-venti-session']) {
          // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- the document without the operation
          delete item[method];
        }
      }
    }
  });

  assert.equal(unmarked.sessionOnly.length, 0);
  assert.deepEqual(unmarked.files, marked.files);
});

test('a name that no longer has an operation, or that two operations would share, stops the generation', () => {
  assert.throws(() => generateWith((spec) => {
    delete spec.paths['/checkouts/{id}/coupon'];
  }), /OVERRIDES names operations the client has no method for.*POST \/checkouts\/\{id\}\/coupon/);

  assert.throws(() => generateWith((spec) => {
    // A second operation of the resource that answers a list from a path with nothing to name it by.
    spec.paths['/banks/{id}'] = { get: operationOf(spec, '/banks', 'get') };
  }), /Two operations would be banks\.list/);
});
