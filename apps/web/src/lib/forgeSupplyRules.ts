/**
 * Port slice 28: Safety Supplies rules shared by the server, the pages and the tests. Pure functions only (no imports),
 * so the unit tests load this file directly. The database enforces the same rules (forge_supply_* functions); these
 * mirror them for the forms and the overview.
 */

// ---------------------------------------------------------------------------
// Vocabularies
// ---------------------------------------------------------------------------

export const INVENTORY_TYPES = ['consumable', 'reusable', 'serialized', 'lot_controlled', 'employee_assigned'] as const
export type InventoryType = (typeof INVENTORY_TYPES)[number]
export const INVENTORY_TYPE_LABELS: Record<InventoryType, string> = {
  consumable: 'Consumable (used up)',
  reusable: 'Reusable (comes back)',
  serialized: 'Serialized (tracked by unit)',
  lot_controlled: 'Lot controlled',
  employee_assigned: 'Assigned to a person (PPE)'
}

export const ROOM_KINDS = ['supply_room', 'warehouse', 'cabinet', 'vehicle', 'job_site', 'other'] as const
export type RoomKind = (typeof ROOM_KINDS)[number]
export const ROOM_KIND_LABELS: Record<RoomKind, string> = {
  supply_room: 'Supply room',
  warehouse: 'Warehouse',
  cabinet: 'Cabinet',
  vehicle: 'Vehicle',
  job_site: 'Job site',
  other: 'Other'
}

export const MOVEMENT_KINDS = [
  'receive',
  'issue',
  'return',
  'transfer_out',
  'transfer_in',
  'adjust',
  'ppe_return',
  'reserve',
  'release'
] as const
export type MovementKind = (typeof MOVEMENT_KINDS)[number]
export const MOVEMENT_LABELS: Record<MovementKind, string> = {
  receive: 'Received',
  issue: 'Issued',
  return: 'Returned',
  transfer_out: 'Moved out',
  transfer_in: 'Moved in',
  adjust: 'Adjusted',
  ppe_return: 'PPE returned',
  reserve: 'Reserved',
  release: 'Released'
}

export const SERIAL_STATUSES = ['available', 'issued', 'assigned', 'out_of_service', 'lost', 'retired'] as const
export type SerialStatus = (typeof SERIAL_STATUSES)[number]
export const SERIAL_STATUS_LABELS: Record<SerialStatus, string> = {
  available: 'Available',
  issued: 'Issued',
  assigned: 'Assigned',
  out_of_service: 'Out of service',
  lost: 'Lost',
  retired: 'Retired'
}

export const RETURN_CONDITIONS = ['good', 'fair', 'damaged', 'unsafe', 'lost'] as const
export type ReturnCondition = (typeof RETURN_CONDITIONS)[number]
export const RETURN_CONDITION_LABELS: Record<ReturnCondition, string> = {
  good: 'Good',
  fair: 'Fair',
  damaged: 'Damaged',
  unsafe: 'Unsafe',
  lost: 'Lost'
}

export const DISPOSITION_LABELS: Record<string, string> = {
  return_to_stock: 'Back to stock',
  scrap: 'Scrapped',
  lost: 'Lost'
}

/** What happens to returned PPE: only good or fair PPE goes back to stock (forge_supply_assignment_return). */
export const returnDisposition = (
  condition: ReturnCondition,
  wanted: 'return_to_stock' | 'scrap' = 'return_to_stock'
) => (condition === 'lost' ? 'lost' : condition === 'damaged' || condition === 'unsafe' ? 'scrap' : wanted)

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export type SupplySettings = {
  allow_negative_stock: boolean
  require_signature: boolean
  allow_training_override: boolean
  expiry_warning_days: number
}

export const DEFAULT_SUPPLY_SETTINGS: SupplySettings = {
  allow_negative_stock: false,
  require_signature: true,
  allow_training_override: false,
  expiry_warning_days: 30
}

export const normalizeSupplySettings = (row: Partial<SupplySettings> | null | undefined): SupplySettings => ({
  allow_negative_stock: row?.allow_negative_stock ?? DEFAULT_SUPPLY_SETTINGS.allow_negative_stock,
  require_signature: row?.require_signature ?? DEFAULT_SUPPLY_SETTINGS.require_signature,
  allow_training_override: row?.allow_training_override ?? DEFAULT_SUPPLY_SETTINGS.allow_training_override,
  expiry_warning_days: Number(row?.expiry_warning_days) || DEFAULT_SUPPLY_SETTINGS.expiry_warning_days
})

export const supplySettingsProblems = (settings: SupplySettings) => {
  const problems: string[] = []

  if (
    !Number.isInteger(settings.expiry_warning_days) ||
    settings.expiry_warning_days < 1 ||
    settings.expiry_warning_days > 365
  )
    problems.push('Warn about expiring lots between 1 and 365 days ahead.')

  return problems
}

// ---------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------

export type ItemTracking = {
  inventory_type: InventoryType
  lot_tracking: boolean
  serial_tracking: boolean
  expiration_tracking: boolean
}

/** The tracking an inventory type implies (the form starts from it; the item can then be adjusted). */
export const trackingFor = (type: InventoryType) => ({
  serial_tracking: type === 'serialized',
  lot_tracking: type === 'lot_controlled',
  assign_to_employee: type === 'employee_assigned'
})

/** Problems with an item's tracking, as forge_supply_item_save refuses them. */
export const itemTrackingProblems = (item: ItemTracking) => {
  const problems: string[] = []

  if (item.serial_tracking && item.lot_tracking)
    problems.push('An item is tracked by serial number or by lot, not both.')
  if (item.expiration_tracking && !item.lot_tracking)
    problems.push('Expiration dates are kept per lot: turn on lot tracking for this item.')

  return problems
}

// ---------------------------------------------------------------------------
// Quantities and stock
// ---------------------------------------------------------------------------

/** Whether a number field holds a value (the forms keep numbers as text). */
export const numberOrNull = (value: unknown) => {
  if (value === null || value === undefined || String(value).trim() === '') return null
  const number = Number(value)

  return Number.isFinite(number) ? number : null
}

/** A quantity without trailing zeros: 12, 2.5. */
export const formatQuantity = (value: number | string | null | undefined) => {
  const number = numberOrNull(value)

  if (number === null) return ''

  return String(Math.round(number * 10000) / 10000)
}

export const formatMoney = (value: number | string | null | undefined) => {
  const number = numberOrNull(value)

  return number === null ? '' : number.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
}

export type StockState = 'out' | 'low' | 'ok'

/** A stock row's state against its reorder point (the room's, else the item's): out at zero or less, low at or under it. */
export const stockState = (available: number, reorderPoint: number | null | undefined): StockState =>
  available <= 0
    ? 'out'
    : reorderPoint !== null && reorderPoint !== undefined && available <= reorderPoint
      ? 'low'
      : 'ok'

export const STOCK_STATE_LABELS: Record<StockState, string> = { out: 'Out of stock', low: 'Low', ok: 'In stock' }

/** How much to order (forge_supply_low_stock): the reorder quantity, else up to the maximum, else back to the reorder point. */
export const suggestedOrder = (row: {
  available: number
  reorder_point: number | null
  max_quantity: number | null
  reorder_quantity: number | null
}) => {
  if ((row.reorder_quantity || 0) > 0) return row.reorder_quantity as number
  if ((row.max_quantity || 0) > row.available) return (row.max_quantity as number) - row.available

  return Math.max((row.reorder_point || 0) - row.available, 0)
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

export const todayIn = (timeZone: string, now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)

export const addDays = (iso: string, days: number) =>
  new Date(Date.parse(iso + 'T12:00:00Z') + days * 86_400_000).toISOString().slice(0, 10)

export const formatDate = (iso: string | null | undefined) => {
  if (!iso) return ''
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)

  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC'
  })
}

export type ExpiryState = 'expired' | 'expiring' | 'ok' | 'none'

/** A lot's expiry against today and the company's warning window. */
export const expiryState = (expiresOn: string | null | undefined, today: string, warningDays: number): ExpiryState => {
  if (!expiresOn) return 'none'
  if (expiresOn < today) return 'expired'
  if (expiresOn <= addDays(today, warningDays)) return 'expiring'

  return 'ok'
}

export const EXPIRY_STATE_LABELS: Record<ExpiryState, string> = {
  expired: 'Expired',
  expiring: 'Expiring soon',
  ok: 'In date',
  none: 'No expiry'
}

/** Lots in the order an issue takes them: first-expiring-first, skipping expired, quarantined and empty lots. */
export const fefoOrder = <
  T extends { expires_on: string | null; received_on?: string | null; status: string; quantity: number }
>(
  lots: T[],
  today: string
) =>
  lots
    .filter(lot => lot.status === 'current' && lot.quantity > 0 && !(lot.expires_on && lot.expires_on < today))
    .sort(
      (a, b) =>
        (a.expires_on || '9999-12-31').localeCompare(b.expires_on || '9999-12-31') ||
        (a.received_on || '9999-12-31').localeCompare(b.received_on || '9999-12-31')
    )

/** PPE replacement standing for an open assignment. */
export const replacementState = (dueOn: string | null | undefined, today: string, warningDays = 30): ExpiryState =>
  expiryState(dueOn, today, warningDays)

// ---------------------------------------------------------------------------
// Issue cart
// ---------------------------------------------------------------------------

export type CartLine = {
  item_id: string
  variant_id: string | null
  quantity: string
  lot_id: string | null
  serial_ids: string[]
  assign: boolean
}

export type CartItem = {
  id: string
  name: string
  serial_tracking: boolean
  lot_tracking: boolean
  assign_to_employee: boolean
  has_variants: boolean
}

/** Problems with an issue before it goes to the database (which checks stock, lots and training). */
export const cartProblems = (
  cart: { personnel_id: string | null; recipient_name: string; signature: string | null; lines: CartLine[] },
  items: Map<string, CartItem>,
  settings: Pick<SupplySettings, 'require_signature'>
) => {
  const problems: string[] = []

  if (!cart.lines.length) problems.push('Add at least one item.')
  if (!cart.personnel_id && !cart.recipient_name.trim()) problems.push('Enter who is receiving the supplies.')
  if (settings.require_signature && !cart.signature) problems.push('The person receiving the supplies must sign.')

  for (const line of cart.lines) {
    const item = items.get(line.item_id)

    if (!item) {
      problems.push('An item in the list was not found.')
      continue
    }

    const quantity = numberOrNull(line.quantity)

    if (quantity === null || quantity <= 0) problems.push(`Enter a quantity over zero for ${item.name}.`)
    if (item.has_variants && !line.variant_id) problems.push(`Choose a size for ${item.name}.`)
    if (item.serial_tracking && quantity !== null && line.serial_ids.length !== quantity)
      problems.push(`Choose the ${quantity} unit(s) of ${item.name} being issued.`)
    if (line.assign && !cart.personnel_id)
      problems.push(`${item.name} is assigned to a person: choose who is receiving it.`)
  }

  return [...new Set(problems)]
}

// ---------------------------------------------------------------------------
// Input helpers
// ---------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)

export const uuidOrNull = (value: unknown) => (isUuid(value) ? value : null)

export const text = (value: unknown, max: number) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null

export const flag = (value: unknown) => value === true || value === 'true' || value === 'on'

const DATE = /^\d{4}-\d{2}-\d{2}$/

export const dateOrNull = (value: unknown) => (typeof value === 'string' && DATE.test(value) ? value : null)

/** A number field as the database reads it ('' for empty); a value that is not a number is kept so the database refuses it. */
export const numberText = (value: unknown) => {
  if (value === null || value === undefined || String(value).trim() === '') return ''
  const number = numberOrNull(value)

  return number === null ? 'not a number' : String(number)
}

export const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(value as T) ? (value as T) : fallback

/** Database errors that aren't already plain language. */
export const friendly = (message: string) =>
  /violates check constraint|invalid input syntax|out of range/.test(message)
    ? 'Some values are out of range. Check the form and try again.'
    : message

// ---------------------------------------------------------------------------
// Port slice 28b: requests and request stations
// ---------------------------------------------------------------------------

export const REQUEST_STATUSES = [
  'submitted',
  'in_review',
  'backordered',
  'approved',
  'ready',
  'partially_fulfilled',
  'fulfilled',
  'denied',
  'cancelled'
] as const
export type RequestStatus = (typeof REQUEST_STATUSES)[number]
export const REQUEST_STATUS_LABELS: Record<RequestStatus, string> = {
  submitted: 'Submitted',
  in_review: 'In review',
  backordered: 'Backordered',
  approved: 'Approved',
  ready: 'Ready for pickup',
  partially_fulfilled: 'Partly handed over',
  fulfilled: 'Fulfilled',
  denied: 'Denied',
  cancelled: 'Cancelled'
}

/** Requests still waiting on the supplies team or the requester. */
export const OPEN_REQUEST_STATUSES: RequestStatus[] = [
  'submitted',
  'in_review',
  'backordered',
  'approved',
  'ready',
  'partially_fulfilled'
]

export const isOpenRequest = (status: string) => (OPEN_REQUEST_STATUSES as string[]).includes(status)

export const REQUEST_LINE_STATUS_LABELS: Record<string, string> = {
  pending: 'Waiting',
  approved: 'Approved',
  backordered: 'Backordered',
  denied: 'Not approved',
  fulfilled: 'Handed over',
  cancelled: 'Cancelled'
}

export const REQUEST_PRIORITIES = ['routine', 'soon', 'urgent'] as const
export type RequestPriority = (typeof REQUEST_PRIORITIES)[number]
export const REQUEST_PRIORITY_LABELS: Record<RequestPriority, string> = {
  routine: 'Routine',
  soon: 'Needed soon',
  urgent: 'Urgent'
}

export const REQUESTER_KINDS = ['employee', 'contractor', 'visitor'] as const
export type RequesterKind = (typeof REQUESTER_KINDS)[number]
export const REQUESTER_KIND_LABELS: Record<RequesterKind, string> = {
  employee: 'Employee',
  contractor: 'Contractor',
  visitor: 'Visitor'
}

/** What a request can have done to it next, by status (mirrors the database functions' status checks). */
export const REQUEST_ACTIONS = ['review', 'approve', 'backorder', 'deny', 'ready', 'fulfil', 'cancel'] as const
export type RequestAction = (typeof REQUEST_ACTIONS)[number]

const ACTION_STATUSES: Record<RequestAction, RequestStatus[]> = {
  review: ['submitted'],
  approve: ['submitted', 'in_review', 'backordered'],
  backorder: ['submitted', 'in_review', 'backordered'],
  deny: ['submitted', 'in_review', 'backordered'],
  ready: ['approved', 'partially_fulfilled'],
  fulfil: ['approved', 'ready', 'partially_fulfilled'],
  cancel: ['submitted', 'in_review', 'backordered', 'approved', 'ready', 'partially_fulfilled']
}

export const requestAllows = (status: string, action: RequestAction) =>
  (ACTION_STATUSES[action] as string[]).includes(status)

export const STATION_CATALOG_MODES = ['requestable', 'categories', 'items', 'in_stock'] as const
export type StationCatalogMode = (typeof STATION_CATALOG_MODES)[number]
export const STATION_CATALOG_LABELS: Record<StationCatalogMode, string> = {
  requestable: 'Every item employees can request',
  categories: 'Items in chosen categories',
  items: 'Chosen items only',
  in_stock: 'Only what is in stock in the supply room'
}

export const STOCK_DISPLAYS = ['hidden', 'availability', 'exact'] as const
export type StockDisplay = (typeof STOCK_DISPLAYS)[number]
export const STOCK_DISPLAY_LABELS: Record<StockDisplay, string> = {
  hidden: "Don't show stock",
  availability: 'In stock, low or out',
  exact: 'How many are in stock'
}

/** What a station shows about stock (1.0 called 5 or fewer low). */
export const stationStockText = (available: number, display: StockDisplay) => {
  if (display === 'hidden') return null
  const state = available <= 0 ? 'Out of stock' : available <= 5 ? 'Low stock' : 'In stock'

  return display === 'exact' ? `${state}: ${formatQuantity(Math.max(available, 0))}` : state
}

export type RequestLineInput = {
  item_id: string | null
  variant_id: string | null
  custom_name: string
  quantity: string
}

export type RequestableItem = {
  item_id: string
  name: string
  max_per_request: number | null
  available: number
  variants: { id: string; name: string }[]
}

/** Problems with a request before it goes to the database (which checks them all again). */
export const requestProblems = (
  request: {
    requester_kind: RequesterKind
    personnel_id: string | null
    requester_name: string
    lines: RequestLineInput[]
  },
  items: Map<string, RequestableItem>,
  station: { allow_custom_items: boolean; allow_out_of_stock: boolean } | null
) => {
  const problems: string[] = []
  const lines = request.lines.filter(line => line.item_id || line.custom_name.trim())

  if (!lines.length) problems.push('Add at least one item.')
  if (lines.length > 50) problems.push('A request can have at most 50 items.')
  if (request.requester_kind === 'employee' && !request.personnel_id) problems.push('Choose who the supplies are for.')
  if (request.requester_kind !== 'employee' && !request.requester_name.trim()) problems.push('Enter your name.')

  for (const line of lines) {
    const quantity = numberOrNull(line.quantity)

    if (!line.item_id) {
      if (station && !station.allow_custom_items) problems.push('This station takes requests for listed items only.')
      if (quantity === null || quantity <= 0)
        problems.push(`Enter a quantity over zero for ${line.custom_name.trim()}.`)
      continue
    }

    const item = items.get(line.item_id)

    if (!item) {
      problems.push("An item on the list can't be requested here.")
      continue
    }

    if (quantity === null || quantity <= 0) problems.push(`Enter a quantity over zero for ${item.name}.`)
    else if (item.max_per_request !== null && quantity > item.max_per_request)
      problems.push(`You can request at most ${formatQuantity(item.max_per_request)} of ${item.name} at a time.`)
    if (item.variants.length && !line.variant_id) problems.push(`Choose a size for ${item.name}.`)
    if (station && !station.allow_out_of_stock && item.available <= 0)
      problems.push(`${item.name} is out of stock here.`)
  }

  return [...new Set(problems)]
}

/** The request lines as the database takes them (blank lines dropped). */
export const requestLinesPayload = (lines: RequestLineInput[]) =>
  lines
    .filter(line => line.item_id || line.custom_name.trim())
    .map(line =>
      line.item_id
        ? { item_id: line.item_id, variant_id: line.variant_id || null, quantity: line.quantity }
        : { custom_name: line.custom_name.trim(), quantity: line.quantity }
    )

/** How much of a line can still be handed over. */
export const lineOutstanding = (line: { quantity_approved: number; quantity_issued: number }) =>
  Math.max(Number(line.quantity_approved) - Number(line.quantity_issued), 0)
