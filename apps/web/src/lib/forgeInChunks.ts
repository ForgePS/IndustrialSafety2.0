// Two PostgREST limits that a real company's data reaches and our test data never did:
//
// 1. A filter like .in('personnel_id', ids) puts every id in the request URL. With a real company's people
//    (Producers Rice Mill has over a thousand) the URL passes the gateway's limit and the request fails with
//    "URI too long". selectInChunks runs the same query once per slice of ids and joins the rows.
// 2. A request returns at most max_rows rows (1000; apps/web/supabase/config.toml, and the same on the production
//    PostgREST), without saying it stopped. selectAllPages, and selectInChunks inside each slice, read page by page.

/** Ids per request. 150 UUIDs (~37 characters each, URL-encoded with commas) keep the URL near 6 KB, under the 8 KB a
 *  default nginx header buffer allows, with room for the rest of the query string. */
export const IN_CHUNK_SIZE = 150

/** At most this many chunk requests run at once, so 8,000 document ids don't open 54 requests together. */
export const IN_CHUNK_CONCURRENCY = 6

/** Rows per page; matches max_rows. */
export const PAGE_SIZE = 1000

type Result<T> = { data: T[] | null; error: { message: string } | null }

/** Splits `items` into slices of at most `size`. */
export const chunk = <T>(items: readonly T[], size = IN_CHUNK_SIZE): T[][] => {
  const out: T[][] = []

  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size))

  return out
}

/** Runs `run` over `items` with at most `limit` in flight, keeping the results in input order. */
export const mapWithConcurrency = async <T, R>(items: readonly T[], limit: number, run: (item: T, index: number) => PromiseLike<R>): Promise<R[]> => {
  const results: R[] = new Array(items.length)
  let next = 0

  const worker = async () => {
    while (next < items.length) {
      const index = next++

      results[index] = await run(items[index]!, index)
    }
  }

  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker))

  return results
}

// A supabase-js query builder can be paged with .range(); a plain promise can't. A builder that already has its own
// limit (.limit() or .range()) is run once as written, so a per-slice cap isn't widened.
const canPage = (builder: any) => typeof builder?.range === 'function' && !builder?.url?.searchParams?.has?.('limit')

/** Every row of one slice: page by page when the query is a builder, else the single result. */
const selectSlice = async <T>(build: () => PromiseLike<Result<T>>): Promise<Result<T>> => {
  const first = build() as any

  if (!canPage(first)) return first

  const rows: T[] = []

  for (let from = 0, builder = first; ; from += PAGE_SIZE, builder = build()) {
    const { data, error } = (await builder.range(from, from + PAGE_SIZE - 1)) as Result<T>

    if (error) return { data: null, error }
    rows.push(...(data || []))
    if (!data || data.length < PAGE_SIZE) return { data: rows, error: null }
  }
}

/**
 * Runs `query` for each slice of `ids` and returns all rows, or the first error. Ids are deduplicated and blanks
 * dropped. When `query` returns a supabase-js builder (don't await it inside), each slice is also read page by page,
 * so a slice of 150 people with 20 rows each is not cut off at 1,000; end the query's order with a unique column
 * (`.order('id')`) so pages neither skip nor repeat rows. The rows of each slice keep the query's own order; pass
 * `compare` to order the joined rows the same way, and apply any overall limit after joining (`.slice(0, n)`).
 */
export const selectInChunks = async <T>(
  ids: readonly (string | number | null | undefined)[],
  query: (chunk: string[]) => PromiseLike<Result<T>>,
  compare?: (a: T, b: T) => number
): Promise<Result<T>> => {
  const unique = [...new Set(ids.filter(id => id !== null && id !== undefined && id !== '').map(String))]

  if (!unique.length) return { data: [], error: null }

  const results = await mapWithConcurrency(chunk(unique), IN_CHUNK_CONCURRENCY, slice => selectSlice(() => query(slice)))
  const failed = results.find(result => result.error)

  if (failed) return { data: null, error: failed.error }

  const rows = results.flatMap(result => result.data || [])

  return { data: compare ? rows.sort(compare) : rows, error: null }
}

/** selectInChunks that returns the rows or throws `failure: message`, for code that throws on a failed read. */
export const fetchInChunks = async <T = any>(
  ids: readonly (string | number | null | undefined)[],
  query: (chunk: string[]) => PromiseLike<Result<T>> | any,
  failure: string,
  compare?: (a: T, b: T) => number
): Promise<T[]> => {
  const { data, error } = await selectInChunks<T>(ids, query, compare)

  if (error) throw new Error(`${failure}: ${error.message}`)

  return data || []
}

/**
 * Every row of a query, a page at a time, until a page comes back short. The query must have a stable order
 * (end it with a unique column) so no row is skipped or repeated between pages.
 */
export const selectAllPages = async <T>(page: (from: number, to: number) => PromiseLike<Result<T>>): Promise<Result<T>> => {
  const rows: T[] = []

  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1)

    if (error) return { data: null, error }
    rows.push(...(data || []))
    if (!data || data.length < PAGE_SIZE) return { data: rows, error: null }
  }
}

/**
 * Every row of an already-built supabase-js query (filters and order applied, not awaited), page by page. For code
 * that builds `let query = ...` across a switch: postgrest-js sends a fresh request on each await and .range()
 * overwrites the offset and limit, so the same builder can be paged. Its order must end in a unique column; add
 * `.order('id')` once before calling, never inside a loop (each .order() call appends).
 */
export const selectAll = <T = any>(query: { range: (from: number, to: number) => PromiseLike<Result<T>> }): Promise<Result<T>> =>
  selectAllPages<T>((from, to) => query.range(from, to))

/** Newest first by a timestamp column, for queries that ordered by it descending. */
export const newestFirst =
  <T extends Record<string, any>>(column: string) =>
  (a: T, b: T) =>
    String(b[column] ?? '').localeCompare(String(a[column] ?? ''))

/**
 * A comparator for `.order(a).order(b, { ascending: false })` chains: each key is a column, `-column` for
 * descending. Nulls sort last ascending and first descending, as PostgreSQL does; numbers compare as numbers.
 */
export const byColumns =
  <T extends Record<string, any>>(...keys: string[]) =>
  (a: T, b: T) => {
    for (const key of keys) {
      const descending = key.startsWith('-')
      const column = descending ? key.slice(1) : key
      const left = a[column]
      const right = b[column]

      if (left === right) continue
      if (left === null || left === undefined) return descending ? -1 : 1
      if (right === null || right === undefined) return descending ? 1 : -1

      const order = typeof left === 'number' && typeof right === 'number' ? left - right : String(left).localeCompare(String(right))

      if (order) return descending ? -order : order
    }

    return 0
  }
