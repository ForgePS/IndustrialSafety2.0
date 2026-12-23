'use server'

import { revalidatePath } from 'next/cache'

import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { covers, loadRoom, supplyRpc } from '@/lib/forgeSupplyAccess'
import { notifyRequester, notifyRequestSubmitted } from '@/lib/forgeSupplyNotify'
import type { Station, SupplyRequest } from '@/lib/forgeSupplyRequests'
import { loadRequest, loadStation, requesterSession } from '@/lib/forgeSupplyRequests'
import {
  dateOrNull,
  flag,
  friendly,
  isOpenRequest,
  isUuid,
  numberText,
  pick,
  REQUEST_PRIORITIES,
  REQUESTER_KINDS,
  STATION_CATALOG_MODES,
  STOCK_DISPLAYS,
  text,
  uuidOrNull
} from '@/lib/forgeSupplyRules'
import { supplySession } from '@/lib/forgeSupplyServer'
import type { SupplySession } from '@/lib/forgeSupplyServer'

/**
 * Port slice 28b: actions on supply requests and request stations. The supplies team (supplies.issue at the request's
 * supply room location) reviews, approves, backorders, denies, readies, hands over and cancels; supplies.manage there
 * sets up stations (each gets its QR sticker); anyone with supplies.request asks for themselves and cancels their own
 * open requests. Everything is checked again here; the database functions check status and stock.
 */

type Result = { error?: string; message?: string; id?: string }

const NO_RIGHT = 'You do not have permission to do that here.'
const NOT_FOUND = "That request wasn't found, or you can't change it."

const db = () => createServiceRoleClient() as any

const refresh = () => revalidatePath('/supplies', 'layout')

const audit = (
  organizationId: string,
  userId: string,
  action: string,
  entityType: string,
  entityId: string,
  afterValue: Record<string, unknown> | null,
  reason: string | null = null
) =>
  writeForgeAudit({
    actorUserId: userId,
    organizationId,
    action,
    entityType,
    entityId,
    beforeValue: null,
    afterValue,
    reason
  }).catch(() => {})

const lineCount = (lines: unknown) => (Array.isArray(lines) ? lines.length : 0)

/** Request lines as typed, for the database (which checks them all). */
const cleanRequestLines = (lines: unknown) =>
  (Array.isArray(lines) ? lines : [])
    .slice(0, 50)
    .map((line: any) =>
      isUuid(line?.item_id)
        ? { item_id: line.item_id, variant_id: uuidOrNull(line.variant_id), quantity: numberText(line.quantity) }
        : {
            custom_name: text(line?.custom_name, 160),
            custom_description: text(line?.custom_description, 1000),
            quantity: numberText(line?.quantity)
          }
    )

// ---------------------------------------------------------------------------
// The supplies team
// ---------------------------------------------------------------------------

const teamRequest = async (
  requestId: string
): Promise<{ who: SupplySession; request: SupplyRequest } | { error: string }> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }
  if (!isUuid(requestId)) return { error: NOT_FOUND }
  const request = await loadRequest(who.organizationId, requestId)

  if (!request) return { error: NOT_FOUND }
  if (!covers(who.rights.issue, request.location_id)) return { error: NO_RIGHT }

  return { who, request }
}

const step = async (
  requestId: string,
  fn: string,
  data: Record<string, unknown> | undefined,
  done: string,
  notice: { kind: string; message: string | null } | null
): Promise<Result> => {
  const loaded = await teamRequest(requestId)

  if ('error' in loaded) return { error: loaded.error }
  const { who, request } = loaded

  const result = await supplyRpc<any>('forge_supply_request_' + fn, {
    p_organization_id: who.organizationId,
    p_actor_user_id: who.userId,
    p_request_id: request.id,
    ...(data === undefined ? {} : { p_data: data })
  })

  if (result.error) return { error: friendly(result.error) }
  await audit(who.organizationId, who.userId, 'supply_request.' + fn, 'forge_supply_request', request.id, data || null)
  if (notice)
    await notifyRequester({
      organizationId: who.organizationId,
      request,
      kind: notice.kind,
      message: notice.message,
      actorUserId: who.userId,
      eventKey: new Date().toISOString()
    })
  refresh()

  return { id: request.id, message: done }
}

export const reviewRequest = async (requestId: string) =>
  step(requestId, 'review', undefined, 'You are reviewing the request.', null)

export const assignRequest = async (requestId: string, userId: string | null) =>
  step(
    requestId,
    'assign',
    { assigned_user_id: uuidOrNull(userId) },
    userId ? 'Request handed over.' : 'Request unassigned.',
    null
  )

export type LineQuantity = { line_id: string; quantity?: string; note?: string; expected_on?: string }

const cleanLineQuantities = (lines: unknown) =>
  (Array.isArray(lines) ? lines : [])
    .filter((line: any) => isUuid(line?.line_id))
    .slice(0, 50)
    .map((line: any) => ({
      line_id: line.line_id,
      quantity: numberText(line.quantity),
      note: text(line.note, 500),
      expected_on: dateOrNull(line.expected_on)
    }))

export const approveRequest = async (requestId: string, values: { lines?: LineQuantity[]; message?: string }) => {
  const message = text(values.message, 1000)

  return step(
    requestId,
    'approve',
    { lines: cleanLineQuantities(values.lines), message },
    'Approved. The stock is reserved.',
    {
      kind: 'approved',
      message
    }
  )
}

export const backorderRequest = async (requestId: string, values: { lines?: LineQuantity[]; message?: string }) => {
  const message = text(values.message, 1000)

  return step(requestId, 'backorder', { lines: cleanLineQuantities(values.lines), message }, 'Backordered.', {
    kind: 'backordered',
    message
  })
}

export const denyRequest = async (requestId: string, values: { reason?: string; message?: string }) => {
  const message = text(values.message, 1000)

  return step(requestId, 'deny', { reason: text(values.reason, 1000), message }, 'Request denied.', {
    kind: 'denied',
    message: message || text(values.reason, 1000)
  })
}

export const readyRequest = async (requestId: string, values: { message?: string }) => {
  const message = text(values.message, 1000)

  return step(requestId, 'ready', { message }, 'Marked ready for pickup.', { kind: 'ready', message })
}

export const cancelRequest = async (requestId: string, values: { reason?: string }) => {
  const reason = text(values.reason, 1000)

  return step(requestId, 'cancel', { reason }, 'Request cancelled.', { kind: 'cancelled', message: reason })
}

export const noteRequest = async (requestId: string, values: { note?: string; message?: string }) =>
  step(requestId, 'note', { note: text(values.note, 1000), message: text(values.message, 1000) }, 'Saved.', null)

export type FulfilValues = {
  lines?: { line_id: string; quantity?: string; lot_id?: string | null; serial_ids?: string[]; assign?: boolean }[]
  signature_data_url?: string | null
  note?: string
  training_override_reason?: string
  close?: boolean
}

/** Hand over approved supplies (through the issue, with its signature and training checks). */
export const fulfilRequest = async (requestId: string, values: FulfilValues): Promise<Result> => {
  const loaded = await teamRequest(requestId)

  if ('error' in loaded) return { error: loaded.error }
  const { who, request } = loaded
  const override = text(values.training_override_reason, 500)

  if (override && !covers(who.rights.manage, request.location_id))
    return { error: 'Only a supplies manager here can hand over without the required training.' }

  const signature =
    typeof values.signature_data_url === 'string' && values.signature_data_url.startsWith('data:image/')
      ? values.signature_data_url
      : null

  const data = {
    lines: (Array.isArray(values.lines) ? values.lines : [])
      .filter(line => isUuid(line?.line_id))
      .slice(0, 50)
      .map(line => ({
        line_id: line.line_id,
        quantity: numberText(line.quantity),
        lot_id: uuidOrNull(line.lot_id),
        serial_ids: (Array.isArray(line.serial_ids) ? line.serial_ids : []).filter(isUuid).slice(0, 200),
        assign: typeof line.assign === 'boolean' ? line.assign : null
      })),
    signature_data_url: signature,
    note: text(values.note, 1000),
    training_override_reason: override,
    close: values.close === true
  }

  const result = await supplyRpc<string | null>('forge_supply_request_fulfil', {
    p_organization_id: who.organizationId,
    p_actor_user_id: who.userId,
    p_request_id: request.id,
    p_data: data
  })

  if (result.error) return { error: friendly(result.error) }
  await audit(who.organizationId, who.userId, 'supply_request.fulfil', 'forge_supply_request', request.id, {
    ...data,
    signature_data_url: signature ? '(signed)' : null,
    issue_id: result.data || null
  })
  await notifyRequester({
    organizationId: who.organizationId,
    request,
    kind: 'fulfilled',
    message: null,
    actorUserId: who.userId,
    eventKey: String(result.data || new Date().toISOString())
  })
  refresh()

  return { id: result.data || request.id, message: 'Handed over.' }
}

export type NewRequestValues = {
  supply_location_id?: string
  requester_kind?: string
  personnel_id?: string
  requester_name?: string
  requester_company?: string
  requester_phone?: string
  work_area?: string
  priority?: string
  needed_by?: string
  notes?: string
  lines?: unknown[]
}

const requestData = (values: NewRequestValues) => ({
  requester_company: text(values.requester_company, 160),
  requester_phone: text(values.requester_phone, 40),
  work_area: text(values.work_area, 160),
  priority: pick(values.priority, REQUEST_PRIORITIES, 'routine'),
  needed_by: dateOrNull(values.needed_by),
  notes: text(values.notes, 2000),
  lines: cleanRequestLines(values.lines)
})

/** The supplies team records a request for someone (a phone call, a walk-up). */
export const createRequest = async (values: NewRequestValues): Promise<Result> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }
  const room = isUuid(values.supply_location_id) ? await loadRoom(who.organizationId, values.supply_location_id) : null

  if (!room || room.archived_at || !covers(who.rights.issue, room.location_id))
    return { error: "You can't take requests for that supply room." }
  const kind = pick(values.requester_kind, REQUESTER_KINDS, 'employee')

  const data = {
    source: 'app',
    supply_location_id: room.id,
    requester_kind: kind,
    personnel_id: kind === 'employee' ? uuidOrNull(values.personnel_id) : null,
    requester_name: kind === 'employee' ? null : text(values.requester_name, 160),
    ...requestData(values)
  }

  const result = await supplyRpc<{ id: string; request_number: string }>('forge_supply_request_submit', {
    p_organization_id: who.organizationId,
    p_actor_user_id: who.userId,
    p_data: data
  })

  if (result.error || !result.data) return { error: friendly(result.error || 'Unable to save the request.') }
  await audit(who.organizationId, who.userId, 'supply_request.created', 'forge_supply_request', result.data.id, data)
  const request = await loadRequest(who.organizationId, result.data.id)

  if (request)
    await notifyRequestSubmitted({
      organizationId: who.organizationId,
      request,
      lineCount: lineCount(data.lines),
      roomName: room.name,
      notifyUserIds: [],
      actorUserId: who.userId
    })
  refresh()

  return { id: result.data.id, message: `Request ${result.data.request_number} saved.` }
}

// ---------------------------------------------------------------------------
// Asking for yourself
// ---------------------------------------------------------------------------

/**
 * Ask for supplies for yourself (supplies.request, and a login linked to your personnel record). `requestId` is chosen
 * by a phone in the Field app, so a request it sends again is recorded once (field slice F7b).
 */
export const submitMyRequest = async (values: NewRequestValues, requestId?: string): Promise<Result> => {
  const who = await requesterSession()

  if (!who) return { error: NO_RIGHT }
  if (!who.personnel)
    return { error: "Your login isn't linked to a personnel record. Ask your administrator to link it." }
  if (requestId !== undefined && !isUuid(requestId)) return { error: 'This request could not be read.' }
  const earlier = requestId ? await loadRequest(who.organizationId, requestId) : null
  const resent = Boolean(earlier && earlier.requested_by === who.userId && earlier.personnel_id === who.personnel.id)
  const room = isUuid(values.supply_location_id) ? await loadRoom(who.organizationId, values.supply_location_id) : null

  if (!room || (room.archived_at && !resent)) return { error: 'Choose the supply room to request from.' }

  const data = {
    ...(requestId ? { id: requestId } : {}),
    source: 'app',
    supply_location_id: room.id,
    requester_kind: 'employee',
    personnel_id: who.personnel.id,
    actor_personnel_id: who.personnel.id,
    ...requestData(values)
  }

  const result = await supplyRpc<{ id: string; request_number: string }>('forge_supply_request_submit', {
    p_organization_id: who.organizationId,
    p_actor_user_id: who.userId,
    p_data: data
  })

  if (result.error || !result.data) return { error: friendly(result.error || 'Unable to send the request.') }
  if (!resent) await audit(who.organizationId, who.userId, 'supply_request.created', 'forge_supply_request', result.data.id, data)
  const request = await loadRequest(who.organizationId, result.data.id)

  if (request)
    await notifyRequestSubmitted({
      organizationId: who.organizationId,
      request,
      lineCount: lineCount(data.lines),
      roomName: room.name,
      notifyUserIds: [],
      actorUserId: who.userId
    })
  revalidatePath('/supplies/my-requests')

  return { id: result.data.id, message: `Request ${result.data.request_number} sent to the safety team.` }
}

/** Cancel one of your own open requests. */
export const cancelMyRequest = async (requestId: string, values: { reason?: string }): Promise<Result> => {
  const who = await requesterSession()

  if (!who || !who.personnel || !isUuid(requestId)) return { error: NOT_FOUND }
  const request = await loadRequest(who.organizationId, requestId)

  if (!request || request.personnel_id !== who.personnel.id || !isOpenRequest(request.status))
    return { error: NOT_FOUND }
  const reason = text(values.reason, 1000) || 'No longer needed'

  const result = await supplyRpc('forge_supply_request_cancel', {
    p_organization_id: who.organizationId,
    p_actor_user_id: who.userId,
    p_request_id: request.id,
    p_data: { reason, actor_personnel_id: who.personnel.id }
  })

  if (result.error) return { error: friendly(result.error) }
  await audit(
    who.organizationId,
    who.userId,
    'supply_request.cancel',
    'forge_supply_request',
    request.id,
    { reason },
    reason
  )
  revalidatePath('/supplies/my-requests')

  return { id: request.id, message: 'Request cancelled.' }
}

// ---------------------------------------------------------------------------
// Request stations
// ---------------------------------------------------------------------------

export type StationValues = Record<string, unknown>

const cleanStation = (values: StationValues) => {
  const ids = (value: unknown) => (Array.isArray(value) ? value.filter(isUuid).slice(0, 500) : [])

  return {
    name: text(values.name, 120),
    description: text(values.description, 1000),
    supply_location_id: uuidOrNull(values.supply_location_id),
    work_area: text(values.work_area, 160),
    allow_contractors: flag(values.allow_contractors),
    allow_custom_items: flag(values.allow_custom_items),
    allow_urgent: flag(values.allow_urgent),
    allow_notes: flag(values.allow_notes),
    catalog_mode: pick(values.catalog_mode, STATION_CATALOG_MODES, 'requestable'),
    category_ids: ids(values.category_ids),
    item_ids: ids(values.item_ids),
    stock_display: pick(values.stock_display, STOCK_DISPLAYS, 'availability'),
    allow_out_of_stock: flag(values.allow_out_of_stock),
    notify_user_ids: ids(values.notify_user_ids),
    status: values.status === 'inactive' ? 'inactive' : 'active'
  }
}

/** A station's QR lets people in without a login only as far as the station allows. */
const accessModeFor = (station: Pick<Station, 'allow_contractors'>) =>
  station.allow_contractors ? 'public_report' : 'employee_number'

const createStationQrCode = async (
  organizationId: string,
  userId: string,
  station: Station
): Promise<{ error: string } | { qrNumber: string }> => {
  const supabase = db()

  const { data: qrNumber, error: numberError } = await supabase.rpc('next_forge_qr_number', {
    p_organization_id: organizationId
  })

  if (numberError || !qrNumber) return { error: 'The station was saved, but its QR code could not be numbered.' }

  const { data: qr, error } = await supabase
    .from('forge_qr_codes')
    .insert({
      organization_id: organizationId,
      qr_number: qrNumber,
      name: `Supply requests: ${station.name}`.slice(0, 200),
      status: 'active',
      target_type: 'supply_station',
      target_id: station.id,
      default_action: 'scan_menu',
      access_mode: accessModeFor(station),
      action_config: {
        reportIssue: false,
        markOutOfService: false,
        returnToService: false,
        history: false,
        lotoView: false
      },
      created_by: userId,
      updated_by: userId
    })
    .select('id, qr_number')
    .single()

  if (error || !qr) return { error: 'The station was saved, but its QR code could not be made.' }
  await supabase.from('forge_creator_audit_log').insert({
    actor_user_id: userId,
    organization_id: organizationId,
    action: 'qr.created',
    entity_type: 'managed_qr_code',
    entity_id: qr.id,
    before_value: null,
    after_value: { target_type: 'supply_station', target_id: station.id, access_mode: accessModeFor(station) }
  })

  return { qrNumber: qr.qr_number as string }
}

/** Add or change a request station (supplies.manage at the supply room's location, and the old one's when it moves). */
export const saveStation = async (stationId: string | null, values: StationValues): Promise<Result> => {
  const who = await supplySession()

  if (!who) return { error: NO_RIGHT }
  const data = cleanStation(values)
  const room = data.supply_location_id ? await loadRoom(who.organizationId, data.supply_location_id) : null

  if (!room || room.archived_at || !covers(who.rights.manage, room.location_id))
    return { error: "You can't set up request stations at that supply room." }
  const before = stationId ? await loadStation(who.organizationId, stationId) : null

  if (stationId && (!before || before.status === 'archived' || !covers(who.rights.manage, before.location_id)))
    return { error: NO_RIGHT }

  const result = await supplyRpc<string>('forge_supply_station_save', {
    p_organization_id: who.organizationId,
    p_actor_user_id: who.userId,
    p_station_id: before?.id || null,
    p_data: data
  })

  if (result.error || !result.data) return { error: friendly(result.error || 'Unable to save the station.') }
  const station = (await loadStation(who.organizationId, result.data)) as Station
  let message = 'Station saved.'

  if (!before) {
    const qr = await createStationQrCode(who.organizationId, who.userId, station)

    message = 'error' in qr ? qr.error : `Station added with QR code ${qr.qrNumber}.`
  } else if (before.allow_contractors !== station.allow_contractors) {
    await db()
      .from('forge_qr_codes')
      .update({ access_mode: accessModeFor(station), updated_by: who.userId, updated_at: new Date().toISOString() })
      .eq('organization_id', who.organizationId)
      .eq('target_type', 'supply_station')
      .eq('target_id', station.id)
  }

  await audit(
    who.organizationId,
    who.userId,
    before ? 'supply_station.updated' : 'supply_station.created',
    'forge_supply_station',
    station.id,
    data
  )
  refresh()
  revalidatePath('/qr')

  return { id: station.id, message }
}

/** A new QR sticker for a station that has none (or a lost one). */
export const createStationQr = async (stationId: string): Promise<Result> => {
  const who = await supplySession()

  if (!who || !isUuid(stationId)) return { error: NO_RIGHT }
  const station = await loadStation(who.organizationId, stationId)

  if (!station || station.status === 'archived' || !covers(who.rights.manage, station.location_id))
    return { error: NO_RIGHT }
  const qr = await createStationQrCode(who.organizationId, who.userId, station)

  if ('error' in qr) return { error: qr.error }
  refresh()
  revalidatePath('/qr')

  return { id: station.id, message: `QR code ${qr.qrNumber} made.` }
}

/** Archive a station and its QR stickers (requests already made stay). */
export const archiveStation = async (stationId: string): Promise<Result> => {
  const who = await supplySession()

  if (!who || !isUuid(stationId)) return { error: NO_RIGHT }
  const station = await loadStation(who.organizationId, stationId)

  if (!station || station.status === 'archived' || !covers(who.rights.manage, station.location_id))
    return { error: NO_RIGHT }

  const result = await supplyRpc('forge_supply_station_archive', {
    p_organization_id: who.organizationId,
    p_actor_user_id: who.userId,
    p_station_id: station.id
  })

  if (result.error) return { error: friendly(result.error) }
  const now = new Date().toISOString()

  await db()
    .from('forge_qr_codes')
    .update({ status: 'archived', archived_at: now, archived_by: who.userId, updated_by: who.userId, updated_at: now })
    .eq('organization_id', who.organizationId)
    .eq('target_type', 'supply_station')
    .eq('target_id', station.id)
    .neq('status', 'archived')
  await audit(who.organizationId, who.userId, 'supply_station.archived', 'forge_supply_station', station.id, {
    status: 'archived'
  })
  refresh()
  revalidatePath('/qr')

  return { id: station.id, message: 'Station archived. Its QR code no longer works.' }
}
