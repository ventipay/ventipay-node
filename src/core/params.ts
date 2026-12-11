import type { Query } from './query.ts';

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
