// A PostgREST filter like .in('personnel_id', ids) puts every id in the request URL. With a real company's people
// (Producers Rice Mill has over a thousand) the URL passes the gateway's limit and the request fails with
// "URI too long". selectInChunks runs the same query once per slice of ids and joins the rows.

export const IN_CHUNK_SIZE = 150

type Result<T> = { data: T[] | null; error: { message: string } | null }

/**
 * Runs `query` for each slice of `ids` (in order) and returns all rows, or the first error. The rows of each slice
 * keep the query's own order; pass `compare` to order the joined rows the same way.
 */
export const selectInChunks = async <T>(
  ids: readonly string[],
  query: (chunk: string[]) => PromiseLike<Result<T>>,
  compare?: (a: T, b: T) => number
): Promise<Result<T>> => {
  const unique = [...new Set(ids)]

  if (!unique.length) return { data: [], error: null }

  const chunks: string[][] = []

  for (let index = 0; index < unique.length; index += IN_CHUNK_SIZE) chunks.push(unique.slice(index, index + IN_CHUNK_SIZE))

  const results = await Promise.all(chunks.map(chunk => query(chunk)))
  const failed = results.find(result => result.error)

  if (failed) return { data: null, error: failed.error }

  const rows = results.flatMap(result => result.data || [])

  return { data: compare ? rows.sort(compare) : rows, error: null }
}

// PostgREST returns at most max_rows rows per request (1000; apps/web/supabase/config.toml), without saying it
// stopped. selectAllPages asks for one page at a time until a page comes back short. The query must have a stable
// order (end it with a unique column) so no row is skipped or repeated between pages.
export const PAGE_SIZE = 1000

export const selectAllPages = async <T>(page: (from: number, to: number) => PromiseLike<Result<T>>): Promise<Result<T>> => {
  const rows: T[] = []

  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1)

    if (error) return { data: null, error }
    rows.push(...(data || []))
    if (!data || data.length < PAGE_SIZE) return { data: rows, error: null }
  }
}

/** Newest first by a timestamp column, for queries that ordered by it descending. */
export const newestFirst =
  <T extends Record<string, any>>(column: string) =>
  (a: T, b: T) =>
    String(b[column] ?? '').localeCompare(String(a[column] ?? ''))
