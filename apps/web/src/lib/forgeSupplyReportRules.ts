/**
 * Port slice 28d: pure rules for the Safety Supplies reports and reminders. No server imports, so they run under
 * `node --experimental-strip-types` in unit tests.
 *
 * Movement quantities are signed (an issue is -3, a receipt +3). The usage reports turn them into plain amounts per
 * column, the way 1.0's "issued and transferred by department" report did, and add what was returned.
 */

export type UsageMovement = {
  kind: string
  item_id: string
  variant_id: string | null
  location_id: string
  department_id: string | null
  quantity: number
  unit_cost: number | null

  /** The movement's day in the company's time zone. */
  day: string
}

export type DepartmentUsageRow = {
  department_id: string | null
  item_id: string
  variant_id: string | null
  location_id: string
  issued: number
  returned: number
  moved_out: number
  moved_in: number
  net: number
  cost: number
}

/** Two decimals, half away from zero, without float noise (3 × 1.005 is 3.02). */
export const round2 = (value: number) => {
  const clean = Number(value.toPrecision(12))

  return (Math.sign(clean) * Math.round(Math.abs(clean) * 100 + 1e-9)) / 100
}

const inRange = (day: string, from: string | null, to: string | null) => (!from || day >= from) && (!to || day <= to)

/**
 * Issued, returned and moved quantities per department, item (and size) and location for a period. The net is what the
 * department used: issued less returned. Cost is what was issued at each movement's cost.
 */
export const departmentUsage = (movements: UsageMovement[], from: string | null, to: string | null) => {
  const rows = new Map<string, DepartmentUsageRow>()

  for (const move of movements) {
    if (!inRange(move.day, from, to)) continue
    if (!['issue', 'return', 'ppe_return', 'transfer_out', 'transfer_in'].includes(move.kind)) continue
    const key = [move.department_id || '', move.item_id, move.variant_id || '', move.location_id].join('|')

    const row = rows.get(key) || {
      department_id: move.department_id,
      item_id: move.item_id,
      variant_id: move.variant_id,
      location_id: move.location_id,
      issued: 0,
      returned: 0,
      moved_out: 0,
      moved_in: 0,
      net: 0,
      cost: 0
    }

    const amount = Math.abs(move.quantity)

    if (move.kind === 'issue') {
      row.issued += amount
      row.cost += amount * (move.unit_cost ?? 0)
    } else if (move.kind === 'return' || move.kind === 'ppe_return') row.returned += amount
    else if (move.kind === 'transfer_out') row.moved_out += amount
    else row.moved_in += amount

    rows.set(key, row)
  }

  return [...rows.values()].map(row => ({
    ...row,
    issued: round2(row.issued),
    returned: round2(row.returned),
    moved_out: round2(row.moved_out),
    moved_in: round2(row.moved_in),
    net: round2(row.issued - row.returned),
    cost: round2(row.cost)
  }))
}

export type ItemUsageRow = {
  item_id: string
  variant_id: string | null
  location_id: string
  received: number
  issued: number
  returned: number
  adjusted: number
  moved_in: number
  moved_out: number
  kit_restock: number
  net_change: number
}

/** Every kind of movement per item (and size) and location for a period: 1.0's usage summary. */
export const itemUsage = (movements: UsageMovement[], from: string | null, to: string | null) => {
  const rows = new Map<string, ItemUsageRow>()

  for (const move of movements) {
    if (!inRange(move.day, from, to)) continue
    if (move.kind === 'reserve' || move.kind === 'release') continue
    const key = [move.item_id, move.variant_id || '', move.location_id].join('|')

    const row = rows.get(key) || {
      item_id: move.item_id,
      variant_id: move.variant_id,
      location_id: move.location_id,
      received: 0,
      issued: 0,
      returned: 0,
      adjusted: 0,
      moved_in: 0,
      moved_out: 0,
      kit_restock: 0,
      net_change: 0
    }

    const amount = Math.abs(move.quantity)

    if (move.kind === 'receive') row.received += amount
    else if (move.kind === 'issue') row.issued += amount
    else if (move.kind === 'return' || move.kind === 'ppe_return') row.returned += amount
    else if (move.kind === 'adjust') row.adjusted += move.quantity
    else if (move.kind === 'transfer_in') row.moved_in += amount
    else if (move.kind === 'transfer_out') row.moved_out += amount
    else if (move.kind === 'kit_restock') row.kit_restock += amount
    row.net_change += move.quantity
    rows.set(key, row)
  }

  return [...rows.values()].map(row => ({
    ...row,
    received: round2(row.received),
    issued: round2(row.issued),
    returned: round2(row.returned),
    adjusted: round2(row.adjusted),
    moved_in: round2(row.moved_in),
    moved_out: round2(row.moved_out),
    kit_restock: round2(row.kit_restock),
    net_change: round2(row.net_change)
  }))
}

// ---------------------------------------------------------------------------
// Reminders
// ---------------------------------------------------------------------------

export type ReminderKind = 'stock' | 'lot' | 'assignment' | 'serial' | 'kit'
export type ReminderStage = 'low' | 'out' | 'due_soon' | 'overdue' | 'expiring' | 'expired'

/** Which supplies right hears about each kind of reminder at the subject's location. */
export const REMINDER_RIGHT: Record<ReminderKind, 'stock' | 'issue' | 'inspect'> = {
  stock: 'stock',
  lot: 'stock',
  assignment: 'issue',
  serial: 'inspect',
  kit: 'inspect'
}

export const REMINDER_HEADINGS: Record<ReminderKind, string> = {
  stock: 'Low stock',
  lot: 'Lots expiring',
  assignment: 'PPE due for replacement',
  serial: 'Unit inspections due',
  kit: 'Kit checks due'
}

export const REMINDER_LINKS: Record<ReminderKind, string> = {
  stock: '/supplies/orders/reorder',
  lot: '/supplies',
  assignment: '/supplies/assignments',
  serial: '/supplies/inspections',
  kit: '/supplies/kits'
}

export type Reminder = {
  kind: ReminderKind
  subjectId: string
  stage: ReminderStage
  dueKey: string
  locationId: string
  text: string
}

export const reminderKey = (reminder: Pick<Reminder, 'kind' | 'subjectId' | 'stage' | 'dueKey'>) =>
  [reminder.kind, reminder.subjectId, reminder.stage, reminder.dueKey].join('|')

/**
 * One person's digest: the reminders they haven't had yet, grouped by kind. Returns null when there is nothing new, so
 * nobody gets the same list every day.
 */
export const reminderDigest = (reminders: Reminder[], alreadySent: Set<string>, maxLines = 8) => {
  const fresh = reminders.filter(reminder => !alreadySent.has(reminderKey(reminder)))

  if (!fresh.length) return null

  const kinds = (Object.keys(REMINDER_HEADINGS) as ReminderKind[]).filter(kind =>
    fresh.some(item => item.kind === kind)
  )

  const sections: string[] = []

  for (const kind of kinds) {
    const lines = fresh.filter(item => item.kind === kind)
    const shown = lines.slice(0, maxLines).map(item => `- ${item.text}`)

    if (lines.length > maxLines) shown.push(`- and ${lines.length - maxLines} more`)
    sections.push(`${REMINDER_HEADINGS[kind]} (${lines.length}):\n${shown.join('\n')}`)
  }

  const title =
    kinds.length === 1
      ? `Safety Supplies: ${REMINDER_HEADINGS[kinds[0]].toLowerCase()} (${fresh.length})`
      : `Safety Supplies: ${fresh.length} things need attention`

  return {
    title,
    body: sections.join('\n\n'),
    link: kinds.length === 1 ? REMINDER_LINKS[kinds[0]] : '/supplies',
    fresh
  }
}
