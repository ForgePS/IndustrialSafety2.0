import { createHash, randomBytes } from 'crypto'

import { createServiceRoleClient } from '@repo/supabase/server'

import { selectAllPages, selectInChunks } from '@/lib/forgeInChunks'
import { tenantPermissionOrNull } from '@/lib/forgeLotoServer'
import type { Grant } from '@/lib/forgeSupplyAccess'
import { inScope } from '@/lib/forgeSupplyAccess'
import type { RequestableItem } from '@/lib/forgeSupplyRules'

/**
 * Port slice 28b: server-side loading for safety supply requests and request stations. Writes go through the
 * forge_supply_request_* and forge_supply_station_* database functions; the checks of who may call them are in the
 * server actions (supplies.issue at the request's location to review, approve and fulfil; supplies.manage there for
 * stations; supplies.request for your own requests).
 */

const db = () => createServiceRoleClient() as any

export const REQUEST_PERMISSION = 'supplies.request'

/** A status link for a request made at a station: the token goes to the requester, only its hash is stored. */
export const newStatusToken = () => {
  const token = randomBytes(24).toString('hex')

  return { token, hash: hashStatusToken(token) }
}

export const hashStatusToken = (token: string) => createHash('sha256').update(token).digest('hex')

export const STATUS_TOKEN_PATTERN = /^[0-9a-f]{48}$/

// ---------------------------------------------------------------------------
// Stations
// ---------------------------------------------------------------------------

export type Station = {
  id: string
  name: string
  description: string | null
  supply_location_id: string
  location_id: string
  work_area: string | null
  allow_contractors: boolean
  allow_custom_items: boolean
  allow_urgent: boolean
  allow_notes: boolean
  catalog_mode: string
  category_ids: string[]
  item_ids: string[]
  stock_display: string
  allow_out_of_stock: boolean
  notify_user_ids: string[]
  status: string
  created_at: string
}

const STATION_COLUMNS =
  'id, name, description, supply_location_id, location_id, work_area, allow_contractors, allow_custom_items, allow_urgent, allow_notes, catalog_mode, category_ids, item_ids, stock_display, allow_out_of_stock, notify_user_ids, status, created_at'

export const listStations = async (organizationId: string, grant: Grant | null, { archived = false } = {}) => {
  if (!grant) return [] as Station[]
  let query = db().from('forge_supply_stations').select(STATION_COLUMNS).eq('organization_id', organizationId)

  query = archived ? query.eq('status', 'archived') : query.neq('status', 'archived')
  const { data } = await inScope(query, grant).order('name')

  return (data || []) as Station[]
}

export const loadStation = async (organizationId: string, stationId: string) => {
  const { data } = await db()
    .from('forge_supply_stations')
    .select(STATION_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('id', stationId)
    .maybeSingle()

  return (data || null) as Station | null
}

export type StationQr = {
  id: string
  qr_number: string
  token: string
  status: string
  scan_count: number
  access_mode: string
}

export const stationQrCodes = async (organizationId: string, stationId: string) => {
  const { data } = await db()
    .from('forge_qr_codes')
    .select('id, qr_number, token, status, scan_count, access_mode')
    .eq('organization_id', organizationId)
    .eq('target_type', 'supply_station')
    .eq('target_id', stationId)
    .neq('status', 'archived')
    .order('created_at')

  return (data || []) as StationQr[]
}

/** What a request may ask for from a room, narrowed by the station's catalog when there is one. */
export type OfferedItem = RequestableItem & {
  item_number: string
  description: string | null
  category_id: string | null
  unit_of_measure: string
}

export const requestableItems = async (organizationId: string, supplyLocationId: string, stationId: string | null) => {
  const { data } = await db().rpc('forge_supply_requestable_items', {
    p_organization_id: organizationId,
    p_supply_location_id: supplyLocationId,
    p_station_id: stationId
  })

  return ((data || []) as any[]).map(row => ({
    item_id: row.item_id,
    item_number: row.item_number,
    name: row.name,
    description: row.description,
    category_id: row.category_id,
    unit_of_measure: row.unit_of_measure,
    max_per_request: row.max_per_request === null ? null : Number(row.max_per_request),
    available: Number(row.available) || 0,
    variants: (row.variants || []) as { id: string; name: string }[]
  })) as OfferedItem[]
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

export type SupplyRequest = {
  id: string
  request_number: string
  supply_location_id: string
  location_id: string
  station_id: string | null
  source: string
  requester_kind: string
  personnel_id: string | null
  department_id: string | null
  requester_name: string
  requester_company: string | null
  requester_phone: string | null
  work_area: string | null
  priority: string
  needed_by: string | null
  notes: string | null
  status: string
  assigned_user_id: string | null
  employee_message: string | null
  denial_reason: string | null
  cancel_reason: string | null
  requested_by: string | null
  submitted_at: string
  reviewed_at: string | null
  approved_at: string | null
  approved_by: string | null
  ready_at: string | null
  closed_at: string | null
}

const REQUEST_COLUMNS =
  'id, request_number, supply_location_id, location_id, station_id, source, requester_kind, personnel_id, department_id, requester_name, requester_company, requester_phone, work_area, priority, needed_by, notes, status, assigned_user_id, employee_message, denial_reason, cancel_reason, requested_by, submitted_at, reviewed_at, approved_at, approved_by, ready_at, closed_at'

export type RequestLine = {
  id: string
  line_number: number
  item_id: string | null
  variant_id: string | null
  custom_name: string | null
  custom_description: string | null
  quantity_requested: number
  quantity_approved: number
  quantity_reserved: number
  quantity_issued: number
  status: string
  expected_on: string | null
  status_note: string | null
}

export type RequestEvent = {
  id: string
  kind: string
  from_status: string | null
  to_status: string | null
  message: string | null
  issue_id: string | null
  actor_user_id: string | null
  actor_personnel_id: string | null
  metadata: Record<string, unknown>
  created_at: string
}

export type RequestFilter = {
  status?: string
  open?: boolean
  stationId?: string
  personnelId?: string
  limit?: number
}

export const listRequests = async (organizationId: string, grant: Grant | null, filter: RequestFilter = {}) => {
  if (!grant) return [] as SupplyRequest[]
  let query = db().from('forge_supply_requests').select(REQUEST_COLUMNS).eq('organization_id', organizationId)

  if (filter.status) query = query.eq('status', filter.status)
  else if (filter.open)
    query = query.in('status', ['submitted', 'in_review', 'backordered', 'approved', 'ready', 'partially_fulfilled'])
  if (filter.stationId) query = query.eq('station_id', filter.stationId)
  if (filter.personnelId) query = query.eq('personnel_id', filter.personnelId)

  const { data } = await inScope(query, grant)
    .order('submitted_at', { ascending: false })
    .limit(filter.limit || REQUEST_LIST_LIMIT)

  return (data || []) as SupplyRequest[]
}

/** The requests list shows the newest this many; the page says so when it is full. */
export const REQUEST_LIST_LIMIT = 200

/** A person's own requests (any location: it is their own). */
export const listPersonRequests = async (organizationId: string, personnelId: string, limit = 100) => {
  const { data } = await db()
    .from('forge_supply_requests')
    .select(REQUEST_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('personnel_id', personnelId)
    .order('submitted_at', { ascending: false })
    .limit(limit)

  return (data || []) as SupplyRequest[]
}

const numbers = (line: any): RequestLine => ({
  ...line,
  quantity_requested: Number(line.quantity_requested),
  quantity_approved: Number(line.quantity_approved),
  quantity_reserved: Number(line.quantity_reserved),
  quantity_issued: Number(line.quantity_issued)
})

export const loadRequest = async (organizationId: string, requestId: string) => {
  const { data } = await db()
    .from('forge_supply_requests')
    .select(REQUEST_COLUMNS)
    .eq('organization_id', organizationId)
    .eq('id', requestId)
    .maybeSingle()

  return (data || null) as SupplyRequest | null
}

export const requestDetail = async (organizationId: string, requestId: string) => {
  const request = await loadRequest(organizationId, requestId)

  if (!request) return null

  const [lines, events] = await Promise.all([
    db()
      .from('forge_supply_request_lines')
      .select(
        'id, line_number, item_id, variant_id, custom_name, custom_description, quantity_requested, quantity_approved, quantity_reserved, quantity_issued, status, expected_on, status_note'
      )
      .eq('request_id', request.id)
      .order('line_number'),
    db()
      .from('forge_supply_request_events')
      .select(
        'id, kind, from_status, to_status, message, issue_id, actor_user_id, actor_personnel_id, metadata, created_at'
      )
      .eq('request_id', request.id)
      .order('created_at')
  ])

  return {
    request,
    lines: ((lines.data || []) as any[]).map(numbers),
    events: (events.data || []) as RequestEvent[]
  }
}

export type RequestDetail = NonNullable<Awaited<ReturnType<typeof requestDetail>>>

/** A request found by its status token (the station's "where is my request" link). */
export const requestByStatusToken = async (token: string) => {
  if (!STATUS_TOKEN_PATTERN.test(token || '')) return null

  const { data } = await db()
    .from('forge_supply_requests')
    .select('id, organization_id')
    .eq('status_token_hash', hashStatusToken(token))
    .maybeSingle()

  if (!data) return null

  return requestDetail(data.organization_id, data.id)
}

/** Count of open requests per status, for the request list's tabs. */
export const requestCounts = async (organizationId: string, grant: Grant | null) => {
  const counts: Record<string, number> = {}

  if (!grant) return counts

  // One count per status, so the tabs don't stop at the 1,000 rows a request returns.
  const results = await Promise.all(
    ['submitted', 'in_review', 'backordered', 'approved', 'ready', 'partially_fulfilled'].map(async status => {
      const { count } = await inScope(
        db()
          .from('forge_supply_requests')
          .select('id', { count: 'exact', head: true })
          .eq('organization_id', organizationId)
          .eq('status', status),
        grant
      )

      return [status, count || 0] as const
    })
  )

  for (const [status, count] of results) if (count) counts[status] = count

  return counts
}

// ---------------------------------------------------------------------------
// The person asking for themselves
// ---------------------------------------------------------------------------

/**
 * The signed-in person with supplies.request and the personnel record their login is linked to (null without the
 * permission; personnel null when their login isn't linked to anyone in personnel).
 */
export const requesterSession = async () => {
  const context = await tenantPermissionOrNull(REQUEST_PERMISSION)

  if (!context) return null
  const organizationId = context.activeOrganization.id as string
  const userId = context.user.id as string

  const { data: person } = await db()
    .from('forge_personnel')
    .select('id, first_name, last_name, preferred_name, employee_number, location_id, employment_status')
    .eq('organization_id', organizationId)
    .eq('auth_user_id', userId)
    .is('archived_at', null)
    .maybeSingle()

  return {
    organizationId,
    userId,
    personnel:
      person && person.employment_status !== 'terminated'
        ? {
            id: person.id as string,
            name: [person.preferred_name || person.first_name, person.last_name].filter(Boolean).join(' '),
            employeeNumber: (person.employee_number || null) as string | null,
            locationId: (person.location_id || null) as string | null
          }
        : null
  }
}

export type RequesterSession = NonNullable<Awaited<ReturnType<typeof requesterSession>>>

/** Every active supply room in the company, for someone choosing where to ask. */
export const requestRooms = async (organizationId: string) => {
  const { data } = await db()
    .from('forge_supply_locations')
    .select('id, name, location_id, locations(name)')
    .eq('organization_id', organizationId)
    .is('archived_at', null)
    .order('name')

  return ((data || []) as any[]).map(row => ({
    id: row.id as string,
    name: row.name as string,
    location_id: row.location_id as string,
    location_name: (row.locations?.name || null) as string | null
  }))
}

/** Active members of the company, for choosing who hears about a station's requests. */
export const companyMembers = async (organizationId: string) => {
  const { data } = await selectAllPages<any>((from, to) =>
    db()
      .from('organization_memberships')
      .select('user_id')
      .eq('organization_id', organizationId)
      .eq('is_active', true)
      .order('user_id')
      .range(from, to)
  )

  const ids = [...new Set<string>(((data || []) as any[]).map(row => row.user_id))]

  if (!ids.length) return [] as { id: string; name: string }[]
  const { data: users } = await selectInChunks<any>(ids, chunk =>
    db().from('users').select('user_id, name, email').in('user_id', chunk).order('user_id')
  )

  return ((users || []) as any[])
    .map(row => ({ id: row.user_id as string, name: (row.name || row.email || 'Someone') as string }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** What each supply room offers to a request (the room choice decides the list). */
export const itemsByRoom = async (organizationId: string, roomIds: string[], stationId: string | null = null) => {
  const entries = await Promise.all(
    roomIds.map(async roomId => [roomId, await requestableItems(organizationId, roomId, stationId)] as const)
  )

  return Object.fromEntries(entries) as Record<string, OfferedItem[]>
}

/** A request line as people read it: the item and size, or what was asked for off the list. */
export const lineLabel = (
  line: Pick<RequestLine, 'item_id' | 'variant_id' | 'custom_name'>,
  names: { items: Map<string, { name: string }>; variants: Map<string, string> }
) =>
  line.item_id
    ? (names.items.get(line.item_id)?.name || 'Item') +
      (line.variant_id && names.variants.get(line.variant_id) ? ` (${names.variants.get(line.variant_id)})` : '')
    : `${line.custom_name || 'Item'} (not on the list)`

/** The lines of several requests at once, for lists that show what was asked for. */
export const linesForRequests = async (requestIds: string[]) => {
  if (!requestIds.length) return new Map<string, RequestLine[]>()

  // Grouped by request below, and each request's lines come from one slice, so each keeps its line order.
  const { data } = await selectInChunks<any>(requestIds, chunk =>
    db()
      .from('forge_supply_request_lines')
      .select(
        'id, request_id, line_number, item_id, variant_id, custom_name, custom_description, quantity_requested, quantity_approved, quantity_reserved, quantity_issued, status, expected_on, status_note'
      )
      .in('request_id', chunk)
      .order('line_number')
      .order('id')
  )

  const out = new Map<string, RequestLine[]>()

  for (const row of (data || []) as any[]) out.set(row.request_id, [...(out.get(row.request_id) || []), numbers(row)])

  return out
}
