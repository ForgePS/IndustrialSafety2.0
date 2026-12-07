'use server'

import { revalidatePath } from 'next/cache'

import { loadScanSupplyContext, scanRequester } from './context'
import { recordScanEvent } from '@/lib/forgeScanContext'
import { scanPath } from '@/lib/forgeScanRules'
import { supplyRpc } from '@/lib/forgeSupplyAccess'
import { notifyRequestSubmitted } from '@/lib/forgeSupplyNotify'
import { loadRequest, newStatusToken } from '@/lib/forgeSupplyRequests'
import {
  dateOrNull,
  friendly,
  isUuid,
  numberText,
  pick,
  REQUEST_PRIORITIES,
  text,
  uuidOrNull
} from '@/lib/forgeSupplyRules'

type Result = { error?: string; message?: string; id?: string; href?: string }

/**
 * Port slice 28b: send a supply request from a request station's QR code. Only the token and the typed values come from
 * the browser; the QR, the station (still taking requests) and who is asking are resolved again here. The requester
 * gets a status link (only its hash is stored).
 */
export const submitScanSupplyRequest = async (token: string, values: Record<string, unknown>): Promise<Result> => {
  const loaded = await loadScanSupplyContext(token)

  if (loaded.kind === 'unavailable') return { error: 'This QR code is no longer active.' }
  if (loaded.kind === 'not_station') return { error: 'This QR code is not a supply request station.' }
  if (loaded.kind === 'paused') return { error: "This station isn't taking requests right now." }
  const { qr, viewer, station } = loaded
  const requester = scanRequester(qr, viewer, station)

  if (!requester) return { error: 'Enter your employee number on the scan page first.' }
  const guestKind = values.requester_kind === 'visitor' ? 'visitor' : 'contractor'
  const status = newStatusToken()

  const lines = (Array.isArray(values.lines) ? values.lines : [])
    .slice(0, 50)
    .map((line: any) =>
      isUuid(line?.item_id)
        ? { item_id: line.item_id, variant_id: uuidOrNull(line.variant_id), quantity: numberText(line.quantity) }
        : { custom_name: text(line?.custom_name, 160), quantity: numberText(line?.quantity) }
    )

  const data = {
    source: 'qr',
    station_id: station.id,
    qr_code_id: qr.id,
    requester_kind: requester.kind === 'employee' ? 'employee' : guestKind,
    personnel_id: requester.kind === 'employee' ? requester.personnelId : null,
    actor_personnel_id: requester.kind === 'employee' ? requester.personnelId : null,
    requester_name: requester.kind === 'employee' ? null : text(values.requester_name, 160),
    requester_company: text(values.requester_company, 160),
    requester_phone: text(values.requester_phone, 40),
    work_area: text(values.work_area, 160),
    priority: pick(values.priority, REQUEST_PRIORITIES, 'routine'),
    needed_by: dateOrNull(values.needed_by),
    notes: text(values.notes, 2000),
    status_token_hash: status.hash,
    lines
  }

  const result = await supplyRpc<{ id: string; request_number: string }>('forge_supply_request_submit', {
    p_organization_id: qr.organizationId,
    p_actor_user_id: viewer.kind === 'user' ? viewer.userId : null,
    p_data: data
  })

  await recordScanEvent({
    qr,
    action: 'supply_request',
    viewer,
    result: result.data ? 'ok' : 'failed',
    recordType: 'supply_request',
    recordId: result.data?.id || null,
    metadata: { station_id: station.id, lines: lines.length, requester_kind: data.requester_kind }
  })
  if (result.error || !result.data) return { error: friendly(result.error || 'Unable to send the request.') }

  const request = await loadRequest(qr.organizationId, result.data.id)

  if (request)
    await notifyRequestSubmitted({
      organizationId: qr.organizationId,
      request,
      lineCount: lines.length,
      roomName:
        loaded.target.type === 'supply_station' ? loaded.target.roomName || 'the supply room' : 'the supply room',
      notifyUserIds: station.notify_user_ids || [],
      actorUserId: viewer.kind === 'user' ? viewer.userId : null
    })
  revalidatePath('/supplies', 'layout')

  return {
    id: result.data.id,
    message: `Request ${result.data.request_number} sent.`,
    href: `${scanPath(qr.token)}/supplies/status/${status.token}`
  }
}
