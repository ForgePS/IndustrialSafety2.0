/**
 * Unit tests for src/lib/forgeInChunks.ts: splitting long `.in()` id lists across requests, and reading past the
 * PostgREST row cap (max_rows = 1000) page by page.
 * Run: node --experimental-strip-types --test apps/web/tests/forge-in-chunks.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const {
  IN_CHUNK_SIZE,
  IN_CHUNK_CONCURRENCY,
  PAGE_SIZE,
  chunk,
  mapWithConcurrency,
  selectInChunks,
  fetchInChunks,
  selectAllPages,
  selectAll,
  newestFirst,
  byColumns
} = require(path.join(__dirname, '../src/lib/forgeInChunks.ts'))

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

/**
 * A fake supabase-js builder over `rows`: `.in(column, ids)` filters, `.range(from, to)` slices, `.limit(n)` caps,
 * and awaiting it returns at most PAGE_SIZE rows, like PostgREST. The URL carries `limit` once .limit()/.range() ran.
 */
const fakeBuilder = (rows, log = []) => {
  let filtered = rows
  let offset = 0
  let limit = null
  const url = new URL('http://rest/v1/table')
  const builder = {
    url,
    in(column, ids) {
      const wanted = new Set(ids)

      filtered = filtered.filter(row => wanted.has(row[column]))
      url.searchParams.set(column, `in.(${ids.join(',')})`)

      return builder
    },
    limit(n) {
      limit = n
      url.searchParams.set('limit', String(n))

      return builder
    },
    range(from, to) {
      offset = from
      limit = to - from + 1
      url.searchParams.set('offset', String(from))
      url.searchParams.set('limit', String(limit))

      return builder
    },
    then(resolve, reject) {
      const take = Math.min(limit ?? PAGE_SIZE, PAGE_SIZE)

      log.push({ url: url.toString(), offset, take })

      return Promise.resolve({ data: filtered.slice(offset, offset + take), error: null }).then(resolve, reject)
    }
  }

  return builder
}

test('constants keep a chunk of UUIDs well inside an 8 KB URL', () => {
  assert.equal(PAGE_SIZE, 1000)
  assert.ok(IN_CHUNK_CONCURRENCY >= 1)

  const query = `/rest/v1/forge_training_assignments?select=*&organization_id=eq.${uuid(0)}&personnel_id=in.(${Array.from({ length: IN_CHUNK_SIZE }, (_, i) => uuid(i)).join(',')})&order=assigned_at.desc,id.asc&offset=0&limit=1000`

  assert.ok(encodeURI(query).length < 7000, `URL is ${encodeURI(query).length} characters`)
})

test('chunk splits into slices with a short last one', () => {
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]])
  assert.deepEqual(chunk([], 2), [])
  assert.equal(chunk(Array.from({ length: 451 }, (_, i) => i)).length, Math.ceil(451 / IN_CHUNK_SIZE))
})

test('selectInChunks: an empty (or all-blank) list makes no request', async () => {
  let calls = 0
  const query = () => {
    calls++

    return Promise.resolve({ data: [{ id: 1 }], error: null })
  }

  assert.deepEqual(await selectInChunks([], query), { data: [], error: null })
  assert.deepEqual(await selectInChunks([null, undefined, ''], query), { data: [], error: null })
  assert.equal(calls, 0)
})

test('selectInChunks dedupes ids and keeps every slice under the chunk size', async () => {
  const ids = Array.from({ length: 1177 }, (_, i) => uuid(i))
  const seen = []
  const { data, error } = await selectInChunks([...ids, ...ids.slice(0, 300), null], slice => {
    seen.push(slice)

    return Promise.resolve({ data: slice.map(id => ({ id })), error: null })
  })

  assert.equal(error, null)
  assert.equal(data.length, 1177)
  assert.equal(new Set(data.map(row => row.id)).size, 1177)
  assert.ok(seen.every(slice => slice.length <= IN_CHUNK_SIZE))
  assert.equal(seen.length, Math.ceil(1177 / IN_CHUNK_SIZE))
})

test('selectInChunks returns the first error and no rows', async () => {
  const ids = Array.from({ length: 400 }, (_, i) => uuid(i))
  const result = await selectInChunks(ids, slice =>
    Promise.resolve(slice.includes(uuid(200)) ? { data: null, error: { message: 'URI too long' } } : { data: slice.map(id => ({ id })), error: null })
  )

  assert.deepEqual(result, { data: null, error: { message: 'URI too long' } })
  await assert.rejects(
    fetchInChunks(ids, () => Promise.resolve({ data: null, error: { message: 'boom' } }), 'Unable to load assignments'),
    /Unable to load assignments: boom/
  )
})

test('selectInChunks orders the joined rows with a comparator', async () => {
  const ids = Array.from({ length: 320 }, (_, i) => uuid(i))
  const stamp = i => `2026-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}T00:00:00Z`
  const query = slice => Promise.resolve({ data: slice.map(id => ({ id, assigned_at: stamp(Number(id.slice(-4))) })).sort(newestFirst('assigned_at')), error: null })

  const { data } = await selectInChunks(ids, query, newestFirst('assigned_at'))

  for (let i = 1; i < data.length; i++) assert.ok(data[i - 1].assigned_at >= data[i].assigned_at, `row ${i} out of order`)
})

test('selectInChunks pages a slice that passes the row cap, and leaves a per-slice limit alone', async () => {
  // 150 people with 20 assignments each = 3,000 rows in one slice.
  const people = Array.from({ length: IN_CHUNK_SIZE }, (_, i) => uuid(i))
  const rows = people.flatMap((personnel_id, p) => Array.from({ length: 20 }, (_, a) => ({ id: p * 20 + a, personnel_id })))
  const log = []
  const { data } = await selectInChunks(people, slice => fakeBuilder(rows, log).in('personnel_id', slice))

  assert.equal(data.length, 3000)
  assert.deepEqual(
    log.map(entry => entry.offset),
    [0, 1000, 2000, 3000]
  )

  const capped = await selectInChunks(people, slice => fakeBuilder(rows).in('personnel_id', slice).limit(5))

  assert.equal(capped.data.length, 5, 'a builder with its own .limit() runs once, as written')
})

test('selectInChunks runs at most IN_CHUNK_CONCURRENCY slices at once', async () => {
  let active = 0
  let peak = 0
  const ids = Array.from({ length: IN_CHUNK_SIZE * 20 }, (_, i) => uuid(i))

  await selectInChunks(ids, async slice => {
    active++
    peak = Math.max(peak, active)
    await new Promise(resolve => setTimeout(resolve, 2))
    active--

    return { data: slice, error: null }
  })

  assert.ok(peak <= IN_CHUNK_CONCURRENCY, `peak ${peak}`)
  assert.deepEqual(await mapWithConcurrency([3, 1, 2], 2, async n => n * 10), [30, 10, 20], 'results keep input order')
})

test('selectAllPages reads until a short page', async () => {
  const rows = Array.from({ length: 2500 }, (_, id) => ({ id }))
  const calls = []
  const { data, error } = await selectAllPages((from, to) => {
    calls.push([from, to])

    return Promise.resolve({ data: rows.slice(from, Math.min(to + 1, from + PAGE_SIZE)), error: null })
  })

  assert.equal(error, null)
  assert.equal(data.length, 2500)
  assert.deepEqual(calls, [
    [0, 999],
    [1000, 1999],
    [2000, 2999]
  ])

  const exact = []

  await selectAllPages((from, to) => {
    exact.push(from)

    return Promise.resolve({ data: Array.from({ length: from === 0 ? 1000 : 0 }, (_, id) => ({ id })), error: null })
  })
  assert.deepEqual(exact, [0, 1000], 'a full page asks once more')
})

test('selectAllPages and selectAll stop at an error', async () => {
  let page = 0
  const result = await selectAllPages(() =>
    Promise.resolve(page++ === 0 ? { data: Array.from({ length: 1000 }, (_, id) => ({ id })), error: null } : { data: null, error: { message: 'timeout' } })
  )

  assert.deepEqual(result, { data: null, error: { message: 'timeout' } })

  const all = await selectAll(fakeBuilder(Array.from({ length: 1177 }, (_, id) => ({ id }))))

  assert.equal(all.data.length, 1177, 'selectAll pages the same builder')
})

test('byColumns sorts like an ORDER BY chain', () => {
  const rows = [
    { last: 'Smith', first: 'B', at: '2026-01-02', n: 2 },
    { last: 'Adams', first: 'Z', at: null, n: 10 },
    { last: 'Smith', first: 'A', at: '2026-01-03', n: 1 },
    { last: null, first: 'C', at: '2026-01-01', n: 3 }
  ]

  assert.deepEqual(
    [...rows].sort(byColumns('last', 'first')).map(row => row.first),
    ['Z', 'A', 'B', 'C'],
    'nulls last ascending'
  )
  assert.deepEqual(
    [...rows].sort(byColumns('-at')).map(row => row.first),
    ['Z', 'A', 'B', 'C'],
    'nulls first descending'
  )
  assert.deepEqual(
    [...rows].sort(byColumns('n')).map(row => row.n),
    [1, 2, 3, 10],
    'numbers compare as numbers'
  )
})
