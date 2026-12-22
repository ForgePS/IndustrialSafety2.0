/**
 * Field slice F8a (docs/PORT_F8A_FIELD_MODULES.md): the rules of the crane, machine, warehouse and manufacturing
 * screens in the Field app. Pure, so the tests can load them without a server. What a check does to a record (out of
 * service, line hold) is not decided here: the modules' own actions and SQL functions do that.
 */

// ---------------------------------------------------------------------------------------------------------------------
// Dates, in the company's time zone
// ---------------------------------------------------------------------------------------------------------------------

export const dayIn = (timeZone: string, at: Date | string) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at))

export type LastCheck = { performed_at: string; result: string } | null | undefined

/** The last shift check of a crane or machine, in words, and whether it was done today. The lists look back 14 days. */
export const lastCheckText = (last: LastCheck, timeZone: string, now: Date = new Date()) => {
  if (!last) return { today: false, text: 'No check in 14 days' }
  const today = dayIn(timeZone, last.performed_at) === dayIn(timeZone, now)
  const result = last.result === 'pass' ? 'passed' : 'failed'

  if (today) return { today, text: `Checked today at ${new Date(last.performed_at).toLocaleTimeString('en-US', { timeZone, hour: 'numeric', minute: '2-digit' })}, ${result}` }

  return { today, text: `Last check ${new Date(last.performed_at).toLocaleDateString('en-US', { timeZone, month: 'short', day: 'numeric' })}, ${result}` }
}

/** When a rack's internal inspection is due, in words. Dates are YYYY-MM-DD. */
export const rackDueText = (dueOn: string | null | undefined, today: string) => {
  if (!dueOn) return null
  const day = new Date(dueOn.slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' })

  return dueOn < today ? `Inspection overdue since ${day}` : dueOn === today ? 'Inspection due today' : `Inspection due ${day}`
}

// ---------------------------------------------------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------------------------------------------------

/** Every word of the search is somewhere in the record's text, case ignored. */
export const matchesWords = (query: string, ...parts: Array<string | null | undefined>) => {
  const text = parts.filter(Boolean).join(' ').toLowerCase()

  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every(word => text.includes(word))
}

/** Red rows are not to be used; amber ones need care. */
export type RowTone = 'default' | 'warning' | 'danger'

const TONES: Record<string, RowTone> = { out_of_service: 'danger', safety_hold: 'danger', removed: 'danger', restricted: 'warning' }

export const statusTone = (status: string | null | undefined): RowTone => TONES[String(status || '')] || 'default'

const TONE_ORDER: RowTone[] = ['danger', 'warning', 'default']

/** Red first, then amber, then the rest; the list's own order inside each. */
export const byTone = <T>(rows: T[], tone: (row: T) => RowTone) =>
  rows
    .map((row, index) => ({ row, index, rank: TONE_ORDER.indexOf(tone(row)) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(entry => entry.row)

// ---------------------------------------------------------------------------------------------------------------------
// Sending (online only until F7's queue takes these)
// ---------------------------------------------------------------------------------------------------------------------

export const NO_CONNECTION = 'No connection. This was not sent, and your answers are still on this screen. Send it again when you have a signal.'

/** The request left and no answer came back, so it may have been saved. */
export const LOST_CONNECTION = 'The connection dropped while sending, so this may or may not have been saved. Your answers are still on this screen. Check the record before you send it again.'

/** Next.js throws redirects and not-found answers; those must reach the router. */
export const isRouterSignal = (error: unknown) => String((error as { digest?: unknown } | null)?.digest || '').startsWith('NEXT_')

/**
 * Run a server action from a Field form: never sent without a connection, and a dropped connection comes back as an
 * error to show (the form keeps its answers) instead of taking the screen down.
 */
export const sendOnline = async <R extends { error?: string }>(work: () => Promise<R>, online: () => boolean): Promise<R | { error: string }> => {
  if (!online()) return { error: NO_CONNECTION }

  try {
    return await work()
  } catch (error) {
    if (isRouterSignal(error)) throw error

    return { error: LOST_CONNECTION }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Scan menu
// ---------------------------------------------------------------------------------------------------------------------

/** The Field page of a scanned rack, dock door or production line, when the person's menu has the module. */
export const fieldModuleScanLink = (target: { type: string; id: string }, moduleRoutes: ReadonlySet<string>) => {
  if (target.type === 'warehouse_rack' && moduleRoutes.has('/warehouse')) return { label: 'Rack details', description: 'Status, open damage and inspections.', href: `/field/warehouse/racks/${target.id}` }
  if (target.type === 'warehouse_dock' && moduleRoutes.has('/warehouse')) return { label: 'Dock door details', description: 'Trailers at the door, and releasing them.', href: `/field/warehouse/docks/${target.id}` }
  if (target.type === 'mfg_line' && moduleRoutes.has('/manufacturing')) return { label: 'Line details', description: 'Status, open safety stops and changeovers.', href: `/field/manufacturing/${target.id}` }

  return null
}
