import { VentiPayError } from './errors.ts';
import type { Query } from './query.ts';

/**
 * A path and the ids that go in it, kept apart until the request is made: an id
 * that cannot be one is then refused there, as a rejection like any other
 * mistake in a call, and never thrown by the method itself.
 */
export interface PathTemplate {
  readonly strings: readonly string[];
  readonly ids: readonly string[];
}

export const path = (strings: TemplateStringsArray, ...ids: string[]): PathTemplate => ({ strings, ids });

// An empty id would turn `/checkouts/{id}` into `/checkouts/`, the list, and `.`
// or `..` are resolved away by the URL, to the list or to another resource:
// either way the answer would not be the object asked for.
const segment = (id: unknown): string => {
  if (typeof id !== 'string' || id === '') {
    throw new VentiPayError({ message: 'An id is required, as a non-empty string' });
  }
  if (id === '.' || id === '..') {
    throw new VentiPayError({ message: `"${id}" is not an id` });
  }
  return encodeURIComponent(id);
};

export const resolvePath = (template: string | PathTemplate): string => (typeof template === 'string'
  ? template
  : template.strings.reduce((resolved, string, index) => `${resolved}${segment(template.ids[index - 1])}${string}`));

/**
 * A write takes its parameters as one object, as in 1.x. The few the API reads
 * from the query string (`expand`, ...) are named by the generated method;
 * everything else is the body.
 */
export const splitParams = (
  params: object | null | undefined,
  queryNames: readonly string[],
): { query: Query | undefined; body: Record<string, unknown> | undefined } => {
  if (params === undefined || params === null) {
    return { query: undefined, body: undefined };
  }
  const query: Query = {};
  const body: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(params)) {
    if (queryNames.includes(name)) {
      query[name] = value as Query[string];
    } else {
      body[name] = value;
    }
  }
  return {
    query: Object.keys(query).length > 0 ? query : undefined,
    body: Object.keys(body).length > 0 ? body : undefined,
  };
};
