/**
 * Unit tests for catching a company up (catch-up.cjs): which 1.0 edits are brought into records copied earlier. Made-up
 * rows, no database; legacy-migration-db.cjs runs it on real ones.
 *
 *   node --experimental-strip-types --test scripts/legacy-migration/catch-up.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')

const { openCatchUp, compareFields, sameValue, changedSourceFields, checkCatchUp } = require('./catch-up.cjs')

const COPIED_AT = '2026-12-17T12:00:00Z'
const LATER = '2026-12-28T12:00:00Z'
const lit = value => (value === null || value === undefined ? 'null' : typeof value === 'object' ? `'${JSON.stringify(value)}'::jsonb` : `'${String(value).replace(/'/g, "''")}'`)

/** One copied person (1.0 table `people`, 2.0 table `people2`), settled as migrate-tenant.cjs does it. */
const run = ({ before, now, current, settings, switched = [], updatedAt = LATER, part = {}, hold, locked, module = 'personnel' }) => {
  const sql = []
  const problems = []
  const counts = { [module]: { source: 1, copied: 1, toCopy: 0, skipped: 0 } }
  const links = [{ source_table: 'people', source_id: 'p1', target_table: 'people2', target_id: 't1', source_updated_at: COPIED_AT }]
  let read = 0
  const reader = {
    switched,
    snapshots: () => {
      read += 1

      return new Map([['p1', { id: 'p1', updated_at: COPIED_AT, ...before }]])
    }
  }
  const catchUp = openCatchUp({ org: 'org', links, reader, settings, counts, refreshing: new Set(), sql, lit, problem: (area, table, id, message, more = {}) => problems.push({ area, table, id, message, ...more }) })

  for (const batch of catchUp.batches(module, 'people', 'people2', [{ id: 'p1', updated_at: updatedAt, ...now }])) {
    for (const { row, link, before: copied } of batch) {
      const fields = ({ id, updated_at, ...rest }) => rest

      catchUp.settle({ module, sourceTable: 'people', row, link, before: copied, hold, locked, parts: [{ table: 'public.people2', id: link.target_id, current, variants: [{ before: fields(copied), after: fields(row) }], ...part }] })
    }
  }
  catchUp.finish()

  return { sql, counts: counts[module], decisions: problems.filter(item => item.catch_up === 'decision'), summaries: problems.filter(item => item.catch_up === 'summary'), catchUp, read }
}
const linkMoved = result => result.sql.some(line => line.startsWith('update public.forge_legacy_links'))
const updated = result => result.sql.filter(line => line.startsWith('update public.people2'))

test('a field changed in 1.0 that 2.0 still has as it was copied is brought across, with its link', () => {
  const result = run({ before: { phone: '1', title: 'A' }, now: { phone: '2', title: 'A' }, current: { phone: '1', title: 'Edited in 2.0' } })

  assert.equal(updated(result).length, 1)
  assert.match(updated(result)[0], /set phone = '2' where id = 't1' and phone is not distinct from '1';$/, 'only the changed field, and only while 2.0 still has what was read')
  assert.equal(linkMoved(result), true, 'a 2.0 edit to a field 1.0 did not change is no conflict')
  assert.match(result.sql.at(-1), /and exists \(select 1 from public\.people2 where id = 't1' and phone is not distinct from '2'\);$/, 'the link only moves on when the change went in')
  assert.deepEqual(result.counts, { source: 1, copied: 1, toCopy: 0, skipped: 0, toUpdate: 1 })
  assert.equal(result.decisions.length, 0)
})

test('a field changed on both sides is kept as 2.0 has it and needs a decision; the rest still comes across', () => {
  const result = run({ before: { phone: '1', title: 'A' }, now: { phone: '2', title: 'B' }, current: { phone: '3', title: 'A' } })

  assert.match(updated(result)[0], /set title = 'B' where/)
  assert.equal(linkMoved(result), false, 'the link waits, so the next run sees it again')
  assert.deepEqual(result.decisions[0].fields, ['phone'])
  assert.doesNotMatch(result.decisions[0].message, /'[123]'|\b[AB]\b/, 'no values in the message')
  assert.equal(result.counts.toDecide, 1)
  assert.equal(result.catchUp.undecided.size, 1)
})

test('a decision in the mapping file settles it either way', () => {
  const rows = { before: { phone: '1' }, now: { phone: '2' }, current: { phone: '3' } }
  const keep = run({ ...rows, settings: { records: { 'people:p1': '2x' } } })
  const take = run({ ...rows, settings: { records: { 'people:p1': '1x' } } })

  assert.deepEqual([updated(keep).length, linkMoved(keep), keep.decisions.length], [0, true, 0])
  assert.match(updated(take)[0], /set phone = '2' where id = 't1' and phone is not distinct from '3'/)
  assert.deepEqual([linkMoved(take), take.decisions.length], [true, 0])
})

test('a switched module is never touched, or even read', () => {
  const result = run({ before: { phone: '1' }, now: { phone: '2' }, current: { phone: '1' }, switched: ['personnel'] })

  assert.deepEqual(result.sql, [])
  assert.equal(result.read, 0)
  assert.deepEqual([...result.catchUp.leftInSwitched], [['people|p1', 'personnel']])
  assert.deepEqual(result.counts, { source: 1, copied: 1, toCopy: 0, skipped: 0 })
})

test('a second run changes nothing', () => {
  // The link has moved on to the 1.0 row's time.
  const settled = run({ before: { phone: '2' }, now: { phone: '2' }, current: { phone: '2' }, updatedAt: COPIED_AT })

  assert.deepEqual(settled.sql, [])
  assert.equal(settled.summaries.length, 0)
  // One waiting for a decision is reported again, and still written nowhere.
  assert.deepEqual(run({ before: { phone: '1' }, now: { phone: '2' }, current: { phone: '3' } }).sql, [])
})

test('a change 2.0 has already, or has no place for, only moves the link on', () => {
  const same = run({ before: { phone: '1' }, now: { phone: '2' }, current: { phone: '2' } })
  const unused = run({ before: { phone: '1', contact_email: null }, now: { phone: '1', contact_email: 'x@example.test' }, current: { phone: '1' }, part: { variants: [{ before: { phone: '1' }, after: { phone: '1' } }] } })

  for (const result of [same, unused]) assert.deepEqual([updated(result).length, linkMoved(result), result.decisions.length], [0, true, 0])
  assert.match(unused.summaries[0].message, /Changed there: contact_email 1\. Brought up to date in 2\.0: nothing\. 1 changed nothing 2\.0 keeps/)
  assert.doesNotMatch(unused.summaries[0].message, /example/)
})

test('a locked record is reported, and follows 1.0 only when the mapping file says so', () => {
  const rows = { module: 'osha', locked: 'it is closed in 2.0', before: { phone: '1' }, now: { phone: '2' }, current: { phone: '1' } }
  const reported = run(rows)

  assert.deepEqual([updated(reported).length, linkMoved(reported)], [0, false])
  assert.match(reported.decisions[0].message, /it is closed in 2\.0 \(phone\)/)
  assert.equal(updated(run({ ...rows, settings: { locked: { osha: 'follow' } } })).length, 1)
  assert.equal(updated(run({ ...rows, current: { phone: '3' }, settings: { locked: { osha: 'follow' } } })).length, 0, 'not over an edit made in 2.0')
})

test('a held record is never written, whatever the mapping file says', () => {
  const rows = { module: 'loto', before: { phone: '1' }, now: { phone: '2' }, current: { phone: '1' } }

  for (const settings of [undefined, { locked: { loto: 'follow' } }, { records: { 'people:p1': '1x' } }]) {
    const result = run({ ...rows, hold: { reason: 'it has lockouts in 2.0' }, settings })

    assert.deepEqual([updated(result).length, linkMoved(result), result.decisions.length], [0, false, 1])
  }
  const gone = run({ ...rows, now: { phone: '1' }, hold: { reason: 'it was deleted in 1.0', always: true } })

  assert.equal(gone.decisions.length, 1, 'even with no field changed')
})

test('fields 2.0 takes together wait together, and fields it refuses wait', () => {
  const rows = { before: { department: 'a', position: 'x' }, now: { department: 'b', position: 'y' } }
  const grouped = run({ ...rows, current: { department: 'c', position: 'x' }, part: { groups: [['department', 'position']] } })
  const refused = run({ ...rows, current: { department: 'a', position: 'x' }, part: { check: final => (final.position === 'y' ? [{ fields: ['position'], reason: 'not in that department' }] : []) } })

  assert.equal(updated(grouped).length, 0)
  assert.deepEqual(grouped.decisions[0].fields.sort(), ['department', 'position'])
  assert.match(updated(refused)[0], /set department = 'b' where/)
  assert.deepEqual(refused.decisions[0].fields, ['position'])
})

test('a list kept as one value: written when 2.0 has it as copied, left when 2.0 changed it', () => {
  const settle = current => {
    const sql = []
    const decisions = []
    const catchUp = openCatchUp({ org: 'org', links: [], reader: { switched: [] }, counts: { loto: {} }, refreshing: new Set(), sql, lit, problem: (...args) => decisions.push(args) })

    catchUp.settle({ module: 'loto', sourceTable: 'procedures', row: { id: 1, updated_at: LATER }, link: { target_table: 't' }, before: {}, parts: [{ name: 'steps', before: ['a'], after: ['a', 'b'], current, write: () => ['rewrite steps;'] }] })

    return [sql.includes('rewrite steps;'), decisions.length]
  }

  assert.deepEqual(settle(['a']), [true, 0])
  assert.deepEqual(settle(['a', 'b']), [false, 0])
  assert.deepEqual(settle(['mine']), [false, 1])
})

test('an earlier way of mapping a field counts as what the copy wrote', () => {
  // Before 2.0 had a work email, the copy put the company's address in `email`.
  const variants = [
    { before: { email: null, work_email: 'w@x.test' }, after: { email: 'p@x.test', work_email: 'w@x.test' } },
    { before: { email: 'w@x.test', work_email: null }, after: { email: 'p@x.test', work_email: null } }
  ]

  assert.deepEqual(compareFields({ variants, current: { email: 'w@x.test', work_email: null } }), { set: { email: 'p@x.test' }, conflicts: [] })
  assert.deepEqual(compareFields({ variants, current: { email: 'typed@x.test', work_email: null } }), { set: {}, conflicts: ['email'] })
})

test('a follower moves only with its leader', () => {
  const variants = [{ before: { status: 'open', closed_at: null }, after: { status: 'closed', closed_at: LATER } }]

  assert.deepEqual(compareFields({ variants, current: { status: 'open', closed_at: null }, followers: { closed_at: 'status' } }).set, { status: 'closed', closed_at: LATER })
  assert.deepEqual(compareFields({ variants, current: { status: 'closed', closed_at: COPIED_AT }, followers: { closed_at: 'status' } }).set, {})
})

test('the same value is the same however it is written', () => {
  assert.equal(sameValue('2026-12-17T12:00:00Z', '2026-12-17 12:00:00+00'), true)
  assert.equal(sameValue('08:30', '08:30:00'), true)
  assert.equal(sameValue({ a: 1, b: undefined, c: [1] }, { c: [1], a: 1 }), true)
  assert.equal(sameValue(null, undefined), true)
  assert.equal(sameValue('', null), false)
})

test('changed 1.0 fields are named, payload fields too, without values', () => {
  assert.deepEqual(changedSourceFields({ a: 1, updated_at: 1, source_payload: '{"x":1,"y":2}' }, { a: 2, updated_at: 2, source_payload: { x: 1, y: 3 } }), ['a', 'source_payload.y'])
})

test("the mapping file's catchUp is checked", () => {
  assert.deepEqual(checkCatchUp(undefined), [])
  assert.deepEqual(checkCatchUp({ locked: { osha: 'report', loto: 'follow' }, records: { 'industrial_personnel:abc': '2x' } }), [])
  assert.equal(checkCatchUp({ lock: {}, locked: { forms: 'follow', osha: 'yes' }, records: { abc: '1x', 'industrial_personnel:abc': '3x' } }).length, 5)
  assert.equal(checkCatchUp([]).length, 1)
})
