/**
 * Catching a company up: bringing 1.0 edits into records the copy made earlier (docs/DATA_MIGRATION_1X.md, "Catching
 * up changed records"). migrate-tenant.cjs says what a 1.0 row means in 2.0 (with forge1xMap.ts); this file decides,
 * field by field, what may be written:
 *
 *   changed in 1.0, and 2.0 still has what the copy wrote  → the 1.0 value is brought across
 *   changed in 1.0, and 2.0 has the new value already      → nothing to do
 *   changed in 1.0 and in 2.0                              → 2.0's value is kept, and the record needs a decision
 *   not changed in 1.0                                     → never looked at
 *
 * A record's link is moved on (snapshot, source_updated_at) in the same transaction, and only when nothing on it waits
 * for a decision. No SQL runs here: it is added to the plan's.
 */
const { unwrapPayload } = require('./forge1xMap.ts')

const INSTANT = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/
const CLOCK = /^\d{2}:\d{2}(:\d{2})?$/

const isSql = value => Boolean(value && typeof value === 'object' && 'sql' in value)

/** A value as text that is the same for the same value, however the mapper or Postgres wrote it. */
const canonical = value => {
  if (value === null || value === undefined) return 'null'
  if (isSql(value)) return `sql:${value.sql}`
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (typeof value === 'object') {
    // jsonb doesn't keep key order, and JSON drops undefined.
    return `{${Object.keys(value)
      .filter(key => value[key] !== undefined)
      .sort()
      .map(key => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',')}}`
  }
  if (typeof value === 'string' && INSTANT.test(value) && !Number.isNaN(Date.parse(value))) return `at:${Date.parse(value)}`
  if (typeof value === 'string' && CLOCK.test(value)) return `clock:${value.slice(0, 5)}:${value.slice(6) || '00'}`

  return JSON.stringify(value)
}

const sameValue = (a, b) => canonical(a) === canonical(b)

/**
 * What to do with each field of one 2.0 row. `variants` are the ways the copy has mapped this row over time, newest
 * first: each has the row as copied (`before`) and as it is in 1.0 now (`after`). The newest says what is written; any
 * of them may be what an earlier copy wrote. `followers` ({ closed_at: 'status' }) only move with their leader: 1.0
 * has no time of its own for them, so they would "change" with every edit.
 */
const compareFields = ({ variants, current, followers = {} }) => {
  const set = {}
  const conflicts = []
  const { after } = variants[0]

  for (const field of Object.keys(after)) {
    if (followers[field]) continue
    const mapped = variants.filter(variant => field in variant.before && field in variant.after)

    if (!mapped.some(variant => !sameValue(variant.before[field], variant.after[field]))) continue
    if (sameValue(current[field], after[field])) continue
    if (mapped.some(variant => sameValue(variant.before[field], current[field]))) set[field] = after[field]
    else conflicts.push(field)
  }

  for (const [field, leader] of Object.entries(followers)) {
    if (leader in set && field in after && !sameValue(current[field], after[field])) set[field] = after[field]
  }

  return { set, conflicts }
}

/** The names of the 1.0 fields that differ between two versions of a row (names only: never values). */
const changedSourceFields = (before, now) => {
  const names = (a, b, prefix) => [...new Set([...Object.keys(a || {}), ...Object.keys(b || {})])].filter(key => !sameValue(a?.[key], b?.[key])).map(key => prefix + key)

  return [
    ...names(before, now, '').filter(key => !['updated_at', 'source_payload'].includes(key)),
    ...names(unwrapPayload(before?.source_payload), unwrapPayload(now?.source_payload), 'source_payload.')
  ]
}

const tally = (into, names) => {
  for (const name of names) into.set(name, (into.get(name) || 0) + 1)
}

const listed = counts =>
  [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, n]) => `${name} ${n}`)
    .join(', ')

/** Modules whose approved, closed or otherwise locked records are only reported, unless the mapping file says "follow". */
const LOCKABLE = ['osha', 'loto']

/** What is wrong with the mapping file's catchUp, as checkMapping reports the rest of the file. */
const checkCatchUp = settings => {
  if (settings === undefined || settings === null) return []
  if (typeof settings !== 'object' || Array.isArray(settings)) return ['catchUp: must be an object such as { "locked": { "osha": "report" }, "records": { "industrial_personnel:<1.0 id>": "2x" } }.']
  const problems = Object.keys(settings).filter(key => !['locked', 'records'].includes(key)).map(key => `catchUp: "${key}" isn't one of locked, records.`)

  for (const [module, choice] of Object.entries(settings.locked || {})) {
    if (!LOCKABLE.includes(module)) problems.push(`catchUp.locked: "${module}" isn't one of ${LOCKABLE.join(', ')}.`)
    else if (!['report', 'follow'].includes(choice)) problems.push(`catchUp.locked: "${module}" is "${choice}", which is neither "report" nor "follow".`)
  }
  for (const [record, choice] of Object.entries(settings.records || {})) {
    if (!/^[a-z][a-z0-9_]*:.+$/.test(record)) problems.push(`catchUp.records: "${record}" isn't "<1.0 table>:<1.0 id>".`)
    else if (!['1x', '2x'].includes(choice)) problems.push(`catchUp.records: "${record}" is "${choice}", which is neither "1x" (take 1.0's) nor "2x" (keep 2.0's).`)
  }

  return problems
}

/**
 * The catch-up of one plan. `reader` reads 2.0 (loadTarget's catchUp): switched modules, the links' snapshots and the
 * 2.0 rows, all only for records that changed.
 */
const openCatchUp = ({ org, links, reader, settings, counts, refreshing, sql, problem, lit }) => {
  const switched = new Set(reader.switched)
  const undecided = new Map()
  const leftInSwitched = new Map()
  const totals = new Map()
  const byPair = new Map()

  for (const link of links) {
    const pair = `${link.source_table}|${link.target_table}`

    if (!byPair.has(pair)) byPair.set(pair, new Map())
    byPair.get(pair).set(String(link.source_id), link)
  }

  const totalOf = (module, sourceTable) => {
    if (!totals.has(sourceTable)) totals.set(sourceTable, { module, records: 0, unchanged: 0, source: new Map(), target: new Map() })

    return totals.get(sourceTable)
  }

  /** The 1.0 rows changed since they were copied to `targetTable`, with their links. None for a switched module. */
  const changed = (module, sourceTable, targetTable, rows) => {
    const linked = byPair.get(`${sourceTable}|${targetTable}`)

    if (!linked) return []
    const found = rows.flatMap(row => {
      const link = linked.get(String(row.id))

      return link?.source_updated_at && row.updated_at && Date.parse(row.updated_at) > Date.parse(link.source_updated_at) ? [{ row, link }] : []
    })

    if (!switched.has(module)) return found
    for (const { row } of found) leftInSwitched.set(`${sourceTable}|${row.id}`, module)

    return []
  }

  /** `changed`, a batch at a time with each link's snapshot, so a table of very large rows is never held whole. */
  const batches = function* (module, sourceTable, targetTable, rows, size = 200) {
    const found = changed(module, sourceTable, targetTable, rows)

    for (let start = 0; start < found.length; start += size) {
      const batch = found.slice(start, start + size)
      const snapshots = reader.snapshots(sourceTable, targetTable, batch.map(item => String(item.row.id)))

      yield batch.map(item => ({ ...item, before: snapshots.get(String(item.row.id)) || {} }))
    }
  }

  /**
   * Plans one changed record. `parts` are the 2.0 rows it became:
   *   { table, key, id, current, variants, followers, touch, insert }   fields of a row (current null: `insert` makes it)
   *   { name, before, after, current, write, proof }                    a list kept as one value (people, steps)
   * A list's `write` changes nothing when 2.0 no longer has what was read, and its `proof` is then false (or it stops
   * the run), so an edit made in 2.0 while the copy runs is kept.
   * `check(after, set, current)` of a part gives the fields 2.0 wouldn't accept: [{ fields, reason }].
   * `hold`: why none of it may be written (it was deleted in 1.0, it shares its 2.0 record); `always`: even when
   * nothing 2.0 keeps has changed. `locked`: why it is only reported unless the mapping file says otherwise.
   */
  const settle = ({ module, sourceTable, row, link, before, parts, hold = null, locked = null, snapshot = row }) => {
    const key = `${sourceTable}|${row.id}`
    const choice = settings?.records?.[`${sourceTable}:${row.id}`] || null
    const follow = choice === '1x' || (locked && settings?.locked?.[module] === 'follow')
    const held = []
    const statements = []
    const proofs = []
    const brought = []

    for (const part of parts) {
      if (part.name) {
        if (sameValue(part.before, part.after) || sameValue(part.current, part.after)) continue
        const edited = !sameValue(part.before, part.current)

        if (hold) held.push({ field: part.name, reason: hold.reason })
        else if (locked && !follow) held.push({ field: part.name, reason: locked })
        else if (edited && choice !== '1x') held.push({ field: part.name, reason: null })
        else {
          statements.push(...part.write())
          if (part.proof) proofs.push(part.proof)
          brought.push(part.name)
        }
        continue
      }

      const current = part.current || {}
      const { set, conflicts } = compareFields({ variants: part.variants, current, followers: part.followers })
      const { after } = part.variants[0]
      const holdBack = (fields, reason) => {
        for (const field of fields) {
          if (!(field in set)) continue
          delete set[field]
          if (!part.followers?.[field]) held.push({ field, reason })
          for (const [follower, leader] of Object.entries(part.followers || {})) if (leader === field) delete set[follower]
        }
      }

      for (const field of conflicts) {
        if (choice === '1x') {
          set[field] = after[field]
          for (const [follower, leader] of Object.entries(part.followers || {})) if (leader === field && !sameValue(current[follower], after[follower])) set[follower] = after[follower]
        } else held.push({ field, reason: null })
      }
      if (hold) holdBack(Object.keys(set), hold.reason)
      else if (locked && !follow) holdBack(Object.keys(set), locked)
      // Fields 2.0 only takes together: when one waits, so do the others.
      for (const group of part.groups || []) if (held.some(item => group.includes(item.field))) holdBack(group, 'it goes with a field that waits')
      for (const { fields, reason } of part.check?.({ ...current, ...set }, set, current) || []) holdBack(fields, reason)

      const fields = Object.keys(set)

      if (!fields.length) continue
      const keyColumn = part.key || 'id'

      brought.push(...fields.filter(field => !part.followers?.[field]))
      if (!part.current) statements.push(part.insert(set))
      else {
        // Only while 2.0 still has what this plan read: an edit made since is kept, and the proof below then fails.
        const unchanged = fields.map(field => `${field} is not distinct from ${lit(current[field] ?? null)}`)

        statements.push(`update ${part.table} set ${Object.entries({ ...set, ...part.touch }).map(([field, value]) => `${field} = ${lit(value)}`).join(', ')} where ${keyColumn} = ${lit(part.id)} and ${unchanged.join(' and ')};`)
      }
      proofs.push(`exists (select 1 from ${part.table} where ${keyColumn} = ${lit(part.id)} and ${fields.map(field => `${field} is not distinct from ${lit(set[field] ?? null)}`).join(' and ')})`)
    }

    if (hold?.always && !held.length) held.push({ field: null, reason: hold.reason })
    const waits = held.length > 0 && choice !== '2x'
    const total = totalOf(module, sourceTable)

    refreshing.add(key)
    total.records += 1
    tally(total.source, changedSourceFields(before, snapshot))
    tally(total.target, brought)
    sql.push(...statements)

    if (!waits) {
      if (!brought.length) total.unchanged += 1
      sql.push(
        `update public.forge_legacy_links set source_updated_at = ${lit(row.updated_at)}, snapshot = ${lit(snapshot)} where organization_id = ${lit(org)} and source_table = ${lit(sourceTable)} and source_id = ${lit(String(row.id))} and target_table = ${lit(link.target_table)}${proofs.map(proof => ` and ${proof}`).join('')};`
      )
    } else {
      const edited = held.filter(item => !item.reason).map(item => item.field)
      const reasons = new Map()

      for (const item of held.filter(entry => entry.reason)) reasons.set(item.reason, [...(reasons.get(item.reason) || []), ...(item.field ? [item.field] : [])])
      const why = [
        ...(edited.length ? [`changed in 2.0 as well (${edited.join(', ')})`] : []),
        ...[...reasons].map(([reason, fields]) => `${reason}${fields.length ? ` (${fields.join(', ')})` : ''}`)
      ].join('; ')
      const message = `Changed in 1.0 after it was copied, and needs a decision: ${why}. 2.0 is left as it is for these. Settle it in 2.0, or in the mapping file's catchUp.records ("${sourceTable}:${row.id}").`

      undecided.set(key, { module, message })
      problem(module, sourceTable, row.id, message, { catch_up: 'decision', fields: held.map(item => item.field).filter(Boolean) })
      counts[module].toDecide = (counts[module].toDecide || 0) + 1
    }
    if (brought.length || !waits) counts[module].toUpdate = (counts[module].toUpdate || 0) + 1

    return { brought, waits }
  }

  /** One note a 1.0 table: how many changed, which 1.0 fields, and which 2.0 fields are brought up to date. */
  const finish = () => {
    for (const [sourceTable, { module, records, unchanged, source, target }] of totals) {
      problem(
        module,
        sourceTable,
        null,
        `${records} record(s) changed in 1.0 since they were copied. Changed there: ${listed(source) || 'only the time'}. Brought up to date in 2.0: ${listed(target) || 'nothing'}.${unchanged ? ` ${unchanged} changed nothing 2.0 keeps on the record; their 1.0 snapshot is brought up to date.` : ''}`,
        { catch_up: 'summary' }
      )
    }
  }

  return { batches, settle, finish, switched, undecided, leftInSwitched }
}

module.exports = { openCatchUp, compareFields, sameValue, changedSourceFields, checkCatchUp }
