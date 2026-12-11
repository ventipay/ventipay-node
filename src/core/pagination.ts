import type { APIClient, RequestOptions, WithResponse } from './client.ts';
import { VentiPayError } from './errors.ts';
import type { Query } from './query.ts';

/**
 * Lists. The API answers one page at a time:
 * `{ object: 'list', data, has_more, next_cursor? }`, at most 200 items a page.
 *
 * A list call returns a promise of the first page that is also an async
 * iterator over every item, fetching the following pages as it goes:
 *
 *   const page = await venti.customers.list({ limit: 50 });
 *   for await (const customer of venti.customers.list()) { ... }
 *   const all = await venti.customers.list().toArray({ limit: 1000 });
 *
 * A list started with `ending_before` is walked the other way: towards the
 * start of the list, each page from its last item to its first, so the items
 * keep coming in one continuous order away from the cursor.
 */
export interface List<T> {
  object: 'list';
  data: T[];
  has_more: boolean;
  has_previous?: boolean;
  next_cursor?: string;
  previous_cursor?: string;
}

export interface ListParams {
  /** Items per page: 1 to 200, 10 by default. */
  limit?: number;
  /** Return the items after this cursor (a page's `next_cursor`) or object id. */
  starting_after?: string;
  /** Return the items before this cursor (a page's `previous_cursor`) or object id. */
  ending_before?: string;
}

export interface ToArrayOptions {
  /** Stop after this many items. Required, so a long list is never loaded whole by accident. */
  limit: number;
}

type Identified = { id?: unknown } | undefined;

const MAX_PAGE_SIZE = 200;

const idOf = (item: unknown): string | undefined => {
  const id = (item as Identified)?.id;
  return typeof id === 'string' ? id : undefined;
};

export class ListPromise<T> implements PromiseLike<WithResponse<List<T>>>, AsyncIterable<T> {
  readonly #client: APIClient;
  readonly #path: string;
  readonly #query: Query;
  readonly #options: RequestOptions;
  #first: Promise<WithResponse<List<T>>> | undefined;

  constructor(client: APIClient, path: string, query: Query = {}, options: RequestOptions = {}) {
    this.#client = client;
    this.#path = path;
    this.#query = query;
    this.#options = options;
  }

  #page(query: Query): Promise<WithResponse<List<T>>> {
    return this.#client.request<List<T>>('GET', this.#path, { ...this.#options, query });
  }

  // The request is sent once, whether the list is awaited, iterated or both.
  #firstPage(): Promise<WithResponse<List<T>>> {
    this.#first ??= this.#page(this.#query);
    return this.#first;
  }

  then<TResult1 = WithResponse<List<T>>, TResult2 = never>(
    onfulfilled?: ((value: WithResponse<List<T>>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.#firstPage().then(onfulfilled, onrejected);
  }

  catch<TResult = never>(
    onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null,
  ): Promise<WithResponse<List<T>> | TResult> {
    return this.#firstPage().catch(onrejected);
  }

  finally(onfinally?: (() => void) | null): Promise<WithResponse<List<T>>> {
    return this.#firstPage().finally(onfinally);
  }

  [Symbol.asyncIterator](): AsyncGenerator<T, void, undefined> {
    return this.#walk(this.#query, this.#firstPage());
  }

  async* #walk(query: Query, first: Promise<List<T>>): AsyncGenerator<T, void, undefined> {
    // The API reports each direction on its own: has_more and next_cursor
    // forward, has_previous and previous_cursor backward.
    const backward = query.ending_before !== undefined && query.starting_after === undefined;
    let page = await first;
    for (;;) {
      yield* backward ? [...page.data].reverse() : page.data;
      if (page.data.length === 0 || !(backward ? page.has_previous : page.has_more)) {
        return;
      }
      const cursor = backward
        ? page.previous_cursor ?? idOf(page.data[0])
        : page.next_cursor ?? idOf(page.data[page.data.length - 1]);
      if (cursor === undefined) {
        return;
      }
      page = await this.#page(backward
        ? { ...query, ending_before: cursor }
        : { ...query, starting_after: cursor, ending_before: undefined });
    }
  }

  /** Every item, across pages, up to `limit`. */
  async toArray(options: ToArrayOptions): Promise<T[]> {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- a JavaScript caller may leave the options out
    const limit = options?.limit;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 0) {
      throw new VentiPayError({ message: 'toArray needs a limit: toArray({ limit: 1000 })' });
    }
    const items: T[] = [];
    if (limit === 0) {
      return items;
    }
    // Without a page size of its own, the list is fetched in pages as large as
    // the limit allows instead of the API's default of 10.
    const pages = this.#query.limit === undefined
      ? this.#walk({ ...this.#query, limit: Math.min(limit, MAX_PAGE_SIZE) }, this.#page({ ...this.#query, limit: Math.min(limit, MAX_PAGE_SIZE) }))
      : this[Symbol.asyncIterator]();
    for await (const item of pages) {
      items.push(item);
      if (items.length >= limit) {
        break;
      }
    }
    return items;
  }
}
