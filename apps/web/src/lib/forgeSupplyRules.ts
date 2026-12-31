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
  'release',
  'kit_restock'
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
  release: 'Released',
  kit_restock: 'Kit restocked'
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
  require_count_approval: boolean
  blind_counts: boolean
  require_po_approval: boolean
  enable_purchase_requests: boolean
  inspection_warning_days: number

  /** Port slice 28d: the daily reminders, and how far ahead PPE replacement is reminded. */
  reminders_enabled: boolean
  ppe_replacement_warning_days: number

  /** Port slice 28d: 1.0's monthly department usage email (a scheduled saved report in Reporting). */
  monthly_department_report: boolean
}

export const DEFAULT_SUPPLY_SETTINGS: SupplySettings = {
  allow_negative_stock: false,
  require_signature: true,
  allow_training_override: false,
  expiry_warning_days: 30,
  require_count_approval: false,
  blind_counts: false,
  require_po_approval: false,
  enable_purchase_requests: true,
  inspection_warning_days: 14,
  reminders_enabled: true,
  ppe_replacement_warning_days: 30,
  monthly_department_report: false
}

export const normalizeSupplySettings = (row: Partial<SupplySettings> | null | undefined): SupplySettings => ({
  allow_negative_stock: row?.allow_negative_stock ?? DEFAULT_SUPPLY_SETTINGS.allow_negative_stock,
  require_signature: row?.require_signature ?? DEFAULT_SUPPLY_SETTINGS.require_signature,
  allow_training_override: row?.allow_training_override ?? DEFAULT_SUPPLY_SETTINGS.allow_training_override,
  expiry_warning_days: Number(row?.expiry_warning_days) || DEFAULT_SUPPLY_SETTINGS.expiry_warning_days,
  require_count_approval: row?.require_count_approval ?? DEFAULT_SUPPLY_SETTINGS.require_count_approval,
  blind_counts: row?.blind_counts ?? DEFAULT_SUPPLY_SETTINGS.blind_counts,
  require_po_approval: row?.require_po_approval ?? DEFAULT_SUPPLY_SETTINGS.require_po_approval,
  enable_purchase_requests: row?.enable_purchase_requests ?? DEFAULT_SUPPLY_SETTINGS.enable_purchase_requests,
  inspection_warning_days: Number(row?.inspection_warning_days) || DEFAULT_SUPPLY_SETTINGS.inspection_warning_days,
  reminders_enabled: row?.reminders_enabled ?? DEFAULT_SUPPLY_SETTINGS.reminders_enabled,
  ppe_replacement_warning_days:
    Number(row?.ppe_replacement_warning_days) || DEFAULT_SUPPLY_SETTINGS.ppe_replacement_warning_days,
  monthly_department_report: row?.monthly_department_report ?? DEFAULT_SUPPLY_SETTINGS.monthly_department_report
})

export const supplySettingsProblems = (settings: SupplySettings) => {
  const problems: string[] = []

  if (
    !Number.isInteger(settings.expiry_warning_days) ||
    settings.expiry_warning_days < 1 ||
    settings.expiry_warning_days > 365
  )
    problems.push('Warn about expiring lots between 1 and 365 days ahead.')
  if (
    !Number.isInteger(settings.inspection_warning_days) ||
    settings.inspection_warning_days < 1 ||
    settings.inspection_warning_days > 365
  )
    problems.push('Warn about inspections due between 1 and 365 days ahead.')
  if (
    !Number.isInteger(settings.ppe_replacement_warning_days) ||
    settings.ppe_replacement_warning_days < 1 ||
    settings.ppe_replacement_warning_days > 365
  )
    problems.push('Remind about PPE replacement between 1 and 365 days ahead.')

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

/** The item form's number fields, as forge_supply_items checks them. blankZero: 0 means "not set" (the table wants over 0). */
export const ITEM_NUMBER_FIELDS = [
  { key: 'package_quantity', label: 'Per package', whole: false, blankZero: true, limit: 1e10 },
  { key: 'min_quantity', label: 'Minimum', whole: false, blankZero: false, limit: 1e10 },
  { key: 'max_quantity', label: 'Maximum', whole: false, blankZero: false, limit: 1e10 },
  { key: 'reorder_point', label: 'Reorder at', whole: false, blankZero: false, limit: 1e10 },
  { key: 'reorder_quantity', label: 'Order quantity', whole: false, blankZero: false, limit: 1e10 },
  { key: 'lead_time_days', label: 'Lead time (days)', whole: true, blankZero: false, limit: 2 ** 31 },
  { key: 'standard_cost', label: 'Standard cost', whole: false, blankZero: false, limit: 1e12 },
  { key: 'replace_after_days', label: 'Replace PPE after (days)', whole: true, blankZero: true, limit: 2 ** 31 },
  { key: 'inspection_interval_days', label: 'Inspect units every (days)', whole: true, blankZero: true, limit: 2 ** 31 },
  { key: 'max_per_request', label: 'Most per request', whole: false, blankZero: true, limit: 1e10 }
] as const

export type ItemNumberKey = (typeof ITEM_NUMBER_FIELDS)[number]['key']

const PLAIN_NUMBER = /^-?(\d+\.?\d*|\.\d+)$/
const GROUPED_NUMBER = /^-?\d{1,3}(,\d{3})+(\.\d*)?$/

/**
 * The item's number fields as the database takes them ('' for empty), and a problem naming each field it would refuse.
 * "$12.50" and "1,000" are read as numbers.
 */
export const itemNumbers = (values: Record<string, unknown>) => {
  const numbers = {} as Record<ItemNumberKey, string>
  const problems: string[] = []

  for (const { key, label, whole, blankZero, limit } of ITEM_NUMBER_FIELDS) {
    const typed = String(values[key] ?? '').trim()
    const bare = key === 'standard_cost' ? typed.replace(/^\$\s*/, '') : typed

    numbers[key] = ''
    if (!bare) continue

    if (!PLAIN_NUMBER.test(bare) && !GROUPED_NUMBER.test(bare)) {
      problems.push(`${label}: enter a number only, not "${typed.slice(0, 40)}".`)
      continue
    }

    const number = Number(bare.replace(/,/g, ''))

    if (number < 0) problems.push(`${label} can't be below zero.`)
    else if (whole && !Number.isInteger(number)) problems.push(`${label} must be a whole number.`)
    else if (number >= limit) problems.push(`${label} is too large.`)
    else if (number !== 0 || !blankZero) numbers[key] = String(number)
  }

  if (numbers.min_quantity && numbers.max_quantity && Number(numbers.max_quantity) < Number(numbers.min_quantity))
    problems.push("Maximum can't be less than Minimum.")

  return { numbers, problems }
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

// ---------------------------------------------------------------------------
// Port slice 28c: vendors, purchasing, counts, inspections, kits and recalls
// ---------------------------------------------------------------------------

/**
 * To the cent, half away from zero, as Postgres rounds numeric: 3 × 1.005 is 3.02 there but 3.0149999… in floating
 * point, so the product is first cut to 12 significant digits.
 */
const round2 = (value: number) => {
  const cents = Math.round(Math.abs(Number(value.toPrecision(12))) * 100 + 1e-9) / 100

  return value < 0 ? -cents : cents
}

export const vendorProblems = (vendor: { name: string; email?: string | null }) => {
  const problems: string[] = []

  if (!vendor.name.trim()) problems.push("Enter the vendor's name.")
  if (vendor.email?.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(vendor.email.trim()))
    problems.push('Enter a valid email address for the vendor.')

  return problems
}

export const PO_STATUSES = [
  'draft',
  'approved',
  'ordered',
  'partially_received',
  'received',
  'closed',
  'cancelled'
] as const
export type PoStatus = (typeof PO_STATUSES)[number]
export const PO_STATUS_LABELS: Record<PoStatus, string> = {
  draft: 'Draft',
  approved: 'Approved',
  ordered: 'Ordered',
  partially_received: 'Part received',
  received: 'Received',
  closed: 'Closed short',
  cancelled: 'Cancelled'
}
export const OPEN_PO_STATUSES: PoStatus[] = ['draft', 'approved', 'ordered', 'partially_received']

export type PoAction = 'edit' | 'approve' | 'order' | 'receive' | 'close' | 'cancel'

/** What a purchase order's status allows next (forge_supply_po_*). With approval required, a draft is approved first. */
export const poAllows = (status: string, action: PoAction, requireApproval = false) => {
  switch (action) {
    case 'edit':
    case 'approve':
      return status === 'draft'
    case 'order':
      return status === 'approved' || (status === 'draft' && !requireApproval)
    case 'receive':
      return status === 'ordered' || status === 'partially_received'
    case 'close':
      return status === 'partially_received'
    case 'cancel':
      return status === 'draft' || status === 'approved' || status === 'ordered'
  }
}

export type PoLineInput = {
  item_id: string | null
  variant_id: string | null
  description: string
  quantity: string
  unit_cost: string
  serialized?: boolean
  has_variants?: boolean
  name?: string
}

export const poLineTotal = (quantity: unknown, unitCost: unknown) =>
  round2((numberOrNull(quantity) || 0) * (numberOrNull(unitCost) || 0))

/** An order's subtotal and total, as the database works them out (each line rounded to the cent). */
export const poTotals = (lines: { quantity: unknown; unit_cost: unknown }[], tax: unknown, shipping: unknown) => {
  const subtotal = round2(lines.reduce((sum, line) => sum + poLineTotal(line.quantity, line.unit_cost), 0))

  return { subtotal, total: round2(subtotal + (numberOrNull(tax) || 0) + (numberOrNull(shipping) || 0)) }
}

const isBlankLine = (line: { item_id: string | null; description?: string }) =>
  !line.item_id && !(line.description || '').trim()

/** Lines of an order or purchase request: at least one, quantities over zero, costs not negative, units whole. */
export const poLineProblems = (lines: PoLineInput[], { costRequired = false } = {}) => {
  const filled = lines.filter(line => !isBlankLine(line))
  const problems: string[] = []

  if (!filled.length) return ['Add at least one item.']
  if (filled.length > 200) problems.push('An order can have at most 200 lines.')

  for (const line of filled) {
    const name = line.name || line.description.trim() || 'an item'
    const quantity = numberOrNull(line.quantity)
    const cost = numberOrNull(line.unit_cost)

    if (quantity === null || quantity <= 0) problems.push(`Enter a quantity over zero for ${name}.`)
    else if (line.serialized && !Number.isInteger(quantity)) problems.push(`${name} is ordered in whole units.`)
    if (line.has_variants && !line.variant_id) problems.push(`Choose a size for ${name}.`)
    if (line.unit_cost.trim() && (cost === null || cost < 0)) problems.push(`Enter a cost of zero or more for ${name}.`)
    else if (costRequired && cost === null) problems.push(`Enter the cost of ${name}.`)
  }

  return problems
}

/** Lines for the database: blank lines dropped, a catalog line without its description, a free line without an item. */
export const poLinesPayload = (lines: (PoLineInput & { id?: string | null; note?: string })[]) =>
  lines
    .filter(line => !isBlankLine(line))
    .map(line => ({
      ...(line.id ? { id: line.id } : {}),
      ...(line.item_id
        ? { item_id: line.item_id, variant_id: line.variant_id || null }
        : { description: line.description.trim() }),
      quantity: line.quantity.trim(),
      unit_cost: line.unit_cost.trim(),
      ...(line.note?.trim() ? { note: line.note.trim() } : {})
    }))

export const poOutstanding = (line: { quantity_ordered: number; quantity_received: number }) =>
  Math.max(line.quantity_ordered - line.quantity_received, 0)

export type ReceiveLineInput = {
  name: string
  outstanding: number
  quantity: string
  lot_tracking: boolean
  expiration_tracking: boolean
  serialized: boolean
  lot_number: string
  expires_on: string
  serials: string[]
}

/** Receiving against an order: something received, never more than is still to come, with the lot, expiry and serials. */
export const receiveProblems = (lines: ReceiveLineInput[], today: string) => {
  const problems: string[] = []
  let any = false

  for (const line of lines) {
    const quantity = numberOrNull(line.quantity)

    if (quantity === null || quantity === 0) continue
    any = true
    if (quantity < 0) problems.push(`Enter the quantity received for ${line.name}.`)
    else if (quantity > line.outstanding)
      problems.push(`Only ${formatQuantity(line.outstanding)} of ${line.name} is still to come on this order.`)

    if (line.serialized) {
      const named = line.serials.filter(serial => serial.trim()).length

      if (!Number.isInteger(quantity)) problems.push(`${line.name} is received in whole units.`)
      else if (named && named !== quantity)
        problems.push(`Enter a serial number for each of the ${quantity} units of ${line.name}, or none.`)
    }

    if (line.lot_tracking && !line.lot_number.trim()) problems.push(`Enter the lot number for ${line.name}.`)
    if (line.expiration_tracking && !line.expires_on) problems.push(`Enter the expiration date for ${line.name}.`)
    if (line.expires_on && line.expires_on < today) problems.push(`${line.name} is already expired.`)
  }

  if (!any) return ['Enter what was received.']

  return problems
}

export const PR_STATUSES = ['submitted', 'approved', 'rejected', 'ordered', 'cancelled'] as const
export type PrStatus = (typeof PR_STATUSES)[number]
export const PR_STATUS_LABELS: Record<PrStatus, string> = {
  submitted: 'Waiting for approval',
  approved: 'Approved',
  rejected: 'Rejected',
  ordered: 'On an order',
  cancelled: 'Cancelled'
}

export const prAllows = (status: string, action: 'decide' | 'order' | 'cancel') =>
  action === 'decide'
    ? status === 'submitted'
    : action === 'order'
      ? status === 'approved'
      : status === 'submitted' || status === 'approved'

export const COUNT_STATUSES = ['in_progress', 'submitted', 'completed', 'cancelled'] as const
export type CountStatus = (typeof COUNT_STATUSES)[number]
export const COUNT_STATUS_LABELS: Record<CountStatus, string> = {
  in_progress: 'Counting',
  submitted: 'Waiting for approval',
  completed: 'Completed',
  cancelled: 'Cancelled'
}

export const COUNT_TYPES = ['cycle', 'full', 'spot'] as const
export type CountType = (typeof COUNT_TYPES)[number]
export const COUNT_TYPE_LABELS: Record<CountType, string> = {
  cycle: 'Cycle count',
  full: 'Full count',
  spot: 'Spot check'
}

export const countAllows = (status: string, action: 'record' | 'submit' | 'approve' | 'reopen' | 'cancel') =>
  action === 'record' || action === 'submit'
    ? status === 'in_progress'
    : action === 'cancel'
      ? status === 'in_progress' || status === 'submitted'
      : status === 'submitted'

/** How far a count has got: lines counted, lines in all, and how many differ from what was expected. */
export const countProgress = (lines: { expected: number; counted: number | null }[]) => ({
  counted: lines.filter(line => line.counted !== null).length,
  total: lines.length,
  differences: lines.filter(line => line.counted !== null && line.counted !== line.expected).length
})

export const INSPECTION_TYPES = ['periodic', 'pre_use', 'annual', 'post_incident', 'other'] as const
export type InspectionType = (typeof INSPECTION_TYPES)[number]
export const INSPECTION_TYPE_LABELS: Record<InspectionType, string> = {
  periodic: 'Periodic',
  pre_use: 'Before use',
  annual: 'Annual',
  post_incident: 'After an incident',
  other: 'Other'
}

export const UNIT_CONDITIONS = ['new', 'good', 'fair', 'damaged', 'unsafe'] as const
export type UnitCondition = (typeof UNIT_CONDITIONS)[number]
export const UNIT_CONDITION_LABELS: Record<UnitCondition, string> = {
  new: 'New',
  good: 'Good',
  fair: 'Fair',
  damaged: 'Damaged',
  unsafe: 'Unsafe'
}

export type DueState = 'overdue' | 'due_soon' | 'ok' | 'none'
export const DUE_STATE_LABELS: Record<DueState, string> = {
  overdue: 'Overdue',
  due_soon: 'Due soon',
  ok: 'Up to date',
  none: 'No date set'
}

/** An inspection or kit check date against today and the warning window. */
export const dueState = (dueOn: string | null | undefined, today: string, warningDays: number): DueState => {
  if (!dueOn) return 'none'
  if (dueOn < today) return 'overdue'
  if (dueOn <= addDays(today, warningDays)) return 'due_soon'

  return 'ok'
}

export type InspectionInput = {
  result: string
  condition: string
  deficiencies: string
  inspected_on: string
  next_inspection_on: string
}

export const inspectionProblems = (inspection: InspectionInput, today: string) => {
  const problems: string[] = []

  if (inspection.result !== 'pass' && inspection.result !== 'fail') problems.push('Choose pass or fail.')
  if (inspection.result === 'fail' && !inspection.deficiencies.trim()) problems.push('Describe what failed.')
  if (inspection.result === 'pass' && (inspection.condition === 'damaged' || inspection.condition === 'unsafe'))
    problems.push("A damaged or unsafe unit can't pass.")
  if (inspection.inspected_on && inspection.inspected_on > today)
    problems.push("The inspection date can't be in the future.")
  if (inspection.next_inspection_on && inspection.next_inspection_on <= (inspection.inspected_on || today))
    problems.push('The next inspection must be after this one.')

  return problems
}

/** The next inspection date: the one given, else the inspection date plus the item's interval. */
export const nextInspection = (inspectedOn: string, intervalDays: number | null, given?: string | null) =>
  given || (intervalDays ? addDays(inspectedOn, intervalDays) : null)

export const KIT_TYPES = ['first_aid', 'spill', 'eyewash', 'aed', 'fire', 'trauma', 'other'] as const
export type KitType = (typeof KIT_TYPES)[number]
export const KIT_TYPE_LABELS: Record<KitType, string> = {
  first_aid: 'First aid',
  spill: 'Spill',
  eyewash: 'Eyewash',
  aed: 'AED',
  fire: 'Fire',
  trauma: 'Trauma / bleeding control',
  other: 'Other'
}

export const KIT_STATUSES = ['ready', 'needs_restock', 'expired', 'out_of_service', 'archived'] as const
export type KitStatus = (typeof KIT_STATUSES)[number]
export const KIT_STATUS_LABELS: Record<KitStatus, string> = {
  ready: 'Ready',
  needs_restock: 'Needs restock',
  expired: 'Has expired items',
  out_of_service: 'Out of service',
  archived: 'Archived'
}

export type KitContentState = 'expired' | 'short' | 'expiring' | 'ok'

/** One kit line: expired contents first, then short, then expiring within the warning window. */
export const kitContentState = (
  content: { expected_quantity: number; current_quantity: number; expires_on: string | null },
  today: string,
  warningDays: number
): KitContentState => {
  if (content.current_quantity > 0 && content.expires_on && content.expires_on < today) return 'expired'
  if (content.current_quantity < content.expected_quantity) return 'short'
  if (content.expires_on && content.expires_on <= addDays(today, warningDays)) return 'expiring'

  return 'ok'
}

/** A kit's status from its contents, as forge_supply_kit_refresh works it out. */
export const kitStatusFor = (
  status: string,
  contents: { expected_quantity: number; current_quantity: number; expires_on: string | null }[],
  today: string
) => {
  if (status === 'out_of_service' || status === 'archived') return status
  if (contents.some(content => content.current_quantity > 0 && content.expires_on && content.expires_on < today))
    return 'expired'
  if (contents.some(content => content.current_quantity < content.expected_quantity)) return 'needs_restock'

  return 'ready'
}

/** What to put back in a kit: what is missing on each line. */
export const kitShortfall = (contents: { id: string; expected_quantity: number; current_quantity: number }[]) =>
  contents
    .filter(content => content.current_quantity < content.expected_quantity)
    .map(content => ({ content_id: content.id, quantity: content.expected_quantity - content.current_quantity }))

export const RECALL_MATCH_LABELS: Record<string, string> = {
  lot: 'Lot',
  serial: 'Unit',
  stock: 'Stock',
  assignment: 'With a person'
}

export const RECALL_MATCH_STATUS_LABELS: Record<string, string> = {
  open: 'To deal with',
  quarantined: 'Quarantined',
  removed: 'Removed',
  cleared: 'Not affected'
}

export const RECALL_ACTIONS = ['quarantine', 'remove', 'clear'] as const
export type RecallAction = (typeof RECALL_ACTIONS)[number]
export const RECALL_ACTION_LABELS: Record<RecallAction, string> = {
  quarantine: 'Quarantine',
  remove: 'Remove from stock',
  clear: 'Not affected'
}

/** Whether a recall action fits what was found (forge_supply_recall_act): held items come back first; plain stock is removed. */
export const recallActionAllowed = (match: { match_kind: string; held: boolean }, action: RecallAction) => {
  if (action === 'clear') return true
  if (match.held || match.match_kind === 'assignment') return false
  if (match.match_kind === 'stock') return action === 'remove'

  return true
}

/** Lot or serial numbers typed one per line or separated by commas. */
export const numberList = (value: string) => [
  ...new Set(
    value
      .split(/[\n,]+/)
      .map(part => part.trim())
      .filter(Boolean)
  )
]
