/**
 * Unit tests for src/components/common/optionFilter.ts: the filter box that makes a picker of thousands of documents
 * usable (only the first matches are rendered, the current choice is always kept).
 * Run: node --experimental-strip-types --test apps/web/tests/option-filter.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const { OPTION_FILTER_LIMIT, filterOptions, filterNote } = require(path.join(__dirname, '../src/components/common/optionFilter.ts'))

const docs = Array.from({ length: 8000 }, (_, index) => ({ id: 'd' + index, name: `DOC-${String(index).padStart(4, '0')} ${index % 2 ? 'Lockout' : 'Forklift'} procedure` }))

test('with no query only the first OPTION_FILTER_LIMIT options are shown, and the note says how many there are', () => {
  const result = filterOptions(docs, '')

  assert.equal(result.shown.length, OPTION_FILTER_LIMIT)
  assert.equal(result.total, 8000)
  assert.equal(result.hidden, 8000 - OPTION_FILTER_LIMIT)
  assert.equal(filterNote(result), `Showing ${OPTION_FILTER_LIMIT} of 8,000. Type to narrow.`)
})

test('every word of the query must appear, case-insensitively', () => {
  const result = filterOptions(docs, 'lockout DOC-79')

  assert.deepEqual(
    result.shown.map(item => item.id),
    docs.filter(item => item.name.includes('Lockout') && item.name.includes('DOC-79')).map(item => item.id)
  )
  assert.equal(result.hidden, 0)
  assert.equal(filterNote(result), '')
})

test('a record past the first page is reachable by typing', () => {
  const result = filterOptions(docs, 'DOC-7999')

  assert.deepEqual(result.shown, [docs[7999]])
})

test('the current choice stays in the list even when the query no longer matches it', () => {
  const result = filterOptions(docs, 'DOC-0001', 'd7999')

  assert.deepEqual(result.shown.map(item => item.id), ['d7999', 'd1'])
})

test('an unknown current choice adds nothing', () => {
  assert.deepEqual(filterOptions(docs.slice(0, 3), '', 'missing').shown, docs.slice(0, 3))
})
