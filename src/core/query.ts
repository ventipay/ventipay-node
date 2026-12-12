import { VentiPayError } from './errors.ts';

/**
 * Query strings the way the API reads them: lists as `key[]=a&key[]=b`,
 * nested objects as `key[sub]=value`, dates as ISO 8601. An object or a list
 * inside a list takes its position (`key[0][sub]=value`), so each one stays
 * apart from the next. `undefined` and `null` are left out. Anything else that is not a plain value is refused: a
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
    value.forEach((item, index) => {
      const isNested = typeof item === 'object' && item !== null && !(item instanceof Date);
      append(pairs, isNested ? `${key}[${index}]` : `${key}[]`, item);
    });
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
