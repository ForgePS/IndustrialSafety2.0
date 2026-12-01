'use server'

import { revalidatePath } from 'next/cache'

import type { StartupValues, StopValues } from '@/app/(back)/manufacturing/shared'
import { cleanStartup, cleanStop, friendly } from '@/app/(back)/manufacturing/shared'
import { cleanPhotoPaths } from '@/lib/forgeManufacturingPhotos'
import { loadLine, loadStartupCheck, mfgAudit, mfgRpc } from '@/lib/forgeManufacturingServer'
import { recordScanEvent } from '@/lib/forgeScanContext'

import { loadScanMfgContext, scanMfgRights } from './context'

/**
 * Port slice 25: startup checks and safety stops from a production line QR. Only the token and the typed values come
 * from the browser; the QR, the line and the viewer are resolved again here. The startup check needs a signed-in
 * operator. A safety stop can be reported by an employee identified by number, a signed-in member, or (on a public QR)
 * anyone who gives their name; without a login the stop is recorded with that name and the source 'qr'.
 */

type Result = { error?: string; id?: string; message?: string; status?: string; result?: string }

const refresh = () => revalidatePath('/manufacturing', 'layout')

export const scanStartupCheck = async (token: string, values: StartupValues): Promise<Result> => {
  const loaded = await loadScanMfgContext(token)

  if (loaded.kind === 'unavailable') return { error: 'This QR code is no longer active.' }
  if (loaded.kind !== 'line') return { error: 'This QR code is not for a production line.' }
  const { qr, viewer, line } = loaded

  if (viewer.kind !== 'user') return { error: 'Sign in to do the startup check.' }

  if (!(await scanMfgRights(qr, viewer, line.location_id)).operate) {
    await recordScanEvent({ qr, action: 'inspection_complete', viewer, result: 'denied', recordType: 'mfg_line', recordId: line.id, metadata: { kind: 'mfg_startup_check' } })

    return { error: 'You do not have permission to do startup checks on this line.' }
  }

  const data = cleanStartup(values)
  const result = await mfgRpc<string>('forge_mfg_startup_check', { p_organization_id: qr.organizationId, p_actor_user_id: viewer.userId, p_line_id: line.id, p_data: data })
  const check = result.data ? await loadStartupCheck(qr.organizationId, result.data) : null

  await recordScanEvent({
    qr,
    action: 'inspection_complete',
    viewer,
    result: result.data ? 'ok' : 'failed',
    recordType: 'mfg_line',
    recordId: line.id,
    metadata: { kind: 'mfg_startup_check', check_id: result.data || null, result: check?.result || null }
  })

  if (result.error || !result.data) return { error: friendly(result.error || 'Unable to record the startup check.') }
  await mfgAudit({ organizationId: qr.organizationId, userId: viewer.userId }, 'mfg_startup.checked', 'forge_mfg_startup_check', result.data, {
    line_id: line.id,
    shift: data.shift,
    crew: data.crew.length,
    result: check?.result,
    via: 'qr'
  })
  refresh()

  return {
    id: result.data,
    result: check?.result,
    message:
      check?.result === 'hold'
        ? 'Line held: fix the failed items and record a new startup check before it runs.'
        : check?.result === 'conditional'
          ? 'Started with problems. Fix them during the shift.'
          : 'All clear. The line can start.'
  }
}

export const scanReportStop = async (token: string, values: StopValues): Promise<Result> => {
  const loaded = await loadScanMfgContext(token)

  if (loaded.kind === 'unavailable') return { error: 'This QR code is no longer active.' }
  if (loaded.kind !== 'line') return { error: 'This QR code is not for a production line.' }
  const { qr, viewer, line } = loaded

  if (!(await scanMfgRights(qr, viewer, line.location_id)).report) {
    await recordScanEvent({ qr, action: 'report_issue', viewer, result: 'denied', recordType: 'mfg_line', recordId: line.id, metadata: { kind: 'mfg_safety_stop' } })

    return { error: viewer.kind === 'anonymous' ? 'Enter your employee number on the scan page first.' : 'You do not have permission to report safety stops on this line.' }
  }

  // Photos only from identified viewers (the upload route refuses anyone else).
  const photos = viewer.kind === 'anonymous' ? [] : cleanPhotoPaths(qr.organizationId, line.id, values?.photo_paths)

  if (!photos) return { error: 'A photo does not belong to this line. Upload it again.' }
  const clean = cleanStop(values)
  const name = viewer.kind === 'anonymous' ? clean.stopped_by_name : viewer.name

  if (!name) return { error: 'Give your name.' }
  const actorId = viewer.kind === 'user' ? viewer.userId : null
  const data = { ...clean, stopped_by_name: name }
  const result = await mfgRpc<string>('forge_mfg_report_stop', { p_organization_id: qr.organizationId, p_actor_user_id: actorId, p_line_id: line.id, p_via: 'qr', p_data: data })

  if (result.data) for (const path of photos) await mfgRpc('forge_mfg_add_stop_photo', { p_organization_id: qr.organizationId, p_actor_user_id: actorId, p_stop_id: result.data, p_path: path })
  const after = result.data ? await loadLine(qr.organizationId, line.id) : null

  await recordScanEvent({
    qr,
    action: 'report_issue',
    viewer,
    result: result.data ? 'ok' : 'failed',
    recordType: 'mfg_line',
    recordId: line.id,
    metadata: { kind: 'mfg_safety_stop', stop_id: result.data || null, category: data.category || null, injury: data.injury, line_status: after?.status || null }
  })

  if (result.error || !result.data) return { error: friendly(result.error || 'Unable to report the stop.') }
  await mfgAudit({ organizationId: qr.organizationId, userId: actorId }, 'mfg_stop.reported', 'forge_mfg_safety_stop', result.data, { line_id: line.id, ...data, photos: photos.length, via: 'qr' })
  refresh()

  return {
    id: result.data,
    status: after?.status,
    message: after?.status === 'safety_hold' ? 'Safety stop reported. The line is on safety hold: do not restart it until a manager releases it.' : 'Safety stop reported. Thank you.'
  }
}
