import { VentiPayError } from './errors.ts';

/**
 * Query strings the way the API reads them: lists as `key[]=a&key[]=b`,
 * nested objects as `key[sub]=value`, dates as ISO 8601. `undefined` and
 * `null` are left out. Anything else that is not a plain value is refused: a
 * filter that silently disappears returns a list nobody asked for.
 */
type QueryValue = string | number | boolean | Date | null | undefined | QueryValue[] | { [key: string]: QueryValue };

export type Query = Record<string, QueryValue>;

const refusal = (key: string): string => `The query parameter "${key}" must be a string, number, boolean, date, list or plain object`;

const isPlainObject = (value: object): boolean => {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const append = (pairs: string[], key: string, value: QueryValue): void => {
  if (value === undefined || value === null) {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      append(pairs, `${key}[]`, item);
    }
    return;
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new VentiPayError({ message: `The query parameter "${key}" is an invalid date` });
    }
    pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(value.toISOString())}`);
    return;
  }
  if (typeof value === 'object') {
    if (!isPlainObject(value)) {
      throw new VentiPayError({ message: refusal(key) });
    }
    for (const [name, item] of Object.entries(value)) {
      append(pairs, `${key}[${name}]`, item);
    }
    return;
  }
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
    throw new VentiPayError({ message: refusal(key) });
  }
  pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
};

export const serializeQuery = (query: Query | undefined): string => {
  const pairs: string[] = [];
  for (const [key, value] of Object.entries(query ?? {})) {
    append(pairs, key, value);
  }
  return pairs.join('&');
};
