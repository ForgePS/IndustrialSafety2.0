import { createHash, randomUUID } from 'node:crypto'

import { createServiceRoleClient } from '@repo/supabase/server'

import { submitOfficeDvirAction } from '@/app/(back)/fleet/dvirs/actions'
import { recordCheck } from '@/app/(back)/forklifts/actions'
import { saveFormSubmission, type SaveFormSubmissionInput } from '@/app/(back)/forms/submissionActions'
import { saveInspectionItem } from '@/app/(back)/inspections/actions'
import { submitMyRequest } from '@/app/(back)/supplies/requestActions'
import { completeFieldInspection } from '@/app/field/inspections/actions'
import { submitFieldReport } from '@/app/field/report/actions'
import { isId, mergeAnswer, reportQueueable, type AnswerConflict, type AnswerValue, type QueueKind, type SentAnswer } from '@/lib/fieldOffline/rules'
import { writeForgeAudit } from '@/lib/forgeAudit'
import type { FieldSession } from '@/lib/forgeField'
import { fieldFormsAvailable } from '@/lib/forgeFieldForms'
import { loadFieldInspection, type FieldInspection } from '@/lib/forgeFieldInspections'
import { submitProblem } from '@/lib/forgeFieldProblems'
import { FINISHED_INSPECTION_STATUSES, OPEN_INSPECTION_STATUSES } from '@/lib/forgeFieldRules'

/**
 * Field slice F7a: what a phone's offline queue sends. Each item goes through the same server action as the online
 * screen, with the permissions, scope, module access and record status of the moment it arrives; having waited in a
 * queue gives it no rights. `once` makes a repeat (a lost response) do nothing and answer as the first one did.
 */

export type SyncAnswer = { status: 'done'; result: unknown } | { status: 'busy' } | { status: 'rejected'; error: string; detail?: unknown }

const db = () => createServiceRoleClient() as any
const rejected = (error: string, detail?: unknown): SyncAnswer => ({ status: 'rejected', error, ...(detail === undefined ? {} : { detail }) })

/** A request that claimed an item and then died is given this long before a repeat may take over. */
const CLAIM_MS = 2 * 60_000

/** The receipt's key. The person isn't stored, so a receipt can't name who sent an anonymous report. */
export const receiptKey = (session: Pick<FieldSession, 'organizationId' | 'userId'>, kind: QueueKind, itemId: string) =>
  createHash('sha256').update([session.organizationId, session.userId, kind, itemId.toLowerCase()].join('|')).digest('hex')

/** The tenant guards answer a missing permission with a redirect or a 404 page; here that is a refusal. */
const isNextRefusal = (error: unknown) => /^NEXT_(REDIRECT|NOT_FOUND|HTTP_ERROR_FALLBACK)/.test(String((error as { digest?: unknown })?.digest || ''))

export const once = async (session: FieldSession, kind: QueueKind, itemId: string, perform: () => Promise<SyncAnswer>): Promise<SyncAnswer> => {
  const key = receiptKey(session, kind, itemId)
  const claim = randomUUID()
  const receipts = () => db().from('forge_field_sync_receipts')
  const { error } = await receipts().insert({ item_key: key, organization_id: session.organizationId, kind, claim_id: claim })

  if (error && error.code !== '23505') throw new Error('Unable to claim the item: ' + error.message)

  if (error) {
    const { data: prior, error: readError } = await receipts().select('state, claim_id, claimed_at, result').eq('item_key', key).maybeSingle()

    if (readError) throw new Error('Unable to read the receipt: ' + readError.message)
    if (prior?.state === 'done') return { status: 'done', result: prior.result }

    // Released a moment ago, or still being worked on.
    if (!prior || Date.now() - Date.parse(prior.claimed_at) < CLAIM_MS) return { status: 'busy' }

    const { data: taken } = await receipts().update({ claim_id: claim, claimed_at: new Date().toISOString() }).eq('item_key', key).eq('claim_id', prior.claim_id).eq('state', 'working').select('item_key')

    if (!taken?.length) return { status: 'busy' }
  }

  const release = () => receipts().delete().eq('item_key', key).eq('claim_id', claim)
  let answer: SyncAnswer

  try {
    answer = await perform()
  } catch (thrown) {
    await release()
    if (!isNextRefusal(thrown)) throw thrown

    return rejected('You no longer have permission to do this.')
  }

  if (answer.status !== 'done') {
    await release()

    return answer
  }

  const { error: saveError } = await receipts().update({ state: 'done', finished_at: new Date().toISOString(), result: answer.result ?? null }).eq('item_key', key).eq('claim_id', claim)

  // The work is done either way; the records' own ids still stop a second one.
  if (saveError) console.error('[field] receipt could not be finished', kind, saveError.message)

  return answer
}

// ---------------------------------------------------------------------------------------------------------------------
// Forms
// ---------------------------------------------------------------------------------------------------------------------

const sendForm = async (session: FieldSession, payload: any): Promise<SyncAnswer> => {
  if (!fieldFormsAvailable(session)) return rejected('Your company no longer has Forms, or you no longer have permission to fill them out.')
  if (!isId(payload?.newSubmissionId) && !isId(payload?.submissionId)) return rejected('This form could not be read.')

  const saved = await saveFormSubmission({ ...(payload as SaveFormSubmissionInput), mode: 'submit' })

  if (!saved.ok) return rejected(saved.error, { fieldErrors: saved.fieldErrors || [], conflict: Boolean(saved.conflict) })

  return { status: 'done', result: { id: saved.id, status: saved.status, submissionNumber: saved.submissionNumber } }
}

// ---------------------------------------------------------------------------------------------------------------------
// Inspections
// ---------------------------------------------------------------------------------------------------------------------

const NO_INSPECTION = 'This inspection is no longer available to you. It may have been removed or reassigned.'

const closedMessage = (inspection: { status: string }) =>
  inspection.status === 'closed' ? 'This inspection has already been closed.' : `This inspection was already ${inspection.status === 'approved' ? 'approved' : 'completed'}.`

const readAnswer = (raw: any): AnswerValue => ({ value: typeof raw?.value === 'string' ? raw.value.slice(0, 5000) : null, notes: typeof raw?.notes === 'string' ? raw.notes.slice(0, 2000) : null })

/** Every sent answer against the inspection as it is now. */
const compareAnswers = (loaded: FieldInspection, raw: any) => {
  const take: Array<{ itemId: string; answer: AnswerValue }> = []
  const conflicts: AnswerConflict[] = []
  const merged: Record<string, AnswerValue> = {}

  for (const item of loaded.items) {
    const current: AnswerValue = { value: item.response_value, notes: item.notes }

    merged[item.id] = current
    if (!raw || typeof raw !== 'object' || !raw[item.id]) continue

    const sent: SentAnswer = { ...readAnswer(raw[item.id]), base: readAnswer(raw[item.id].base) }
    const decision = mergeAnswer(current, sent, item.response_type)

    if (decision === 'conflict') conflicts.push({ itemId: item.id, prompt: item.prompt, current })
    if (decision !== 'take') continue

    merged[item.id] = { value: sent.value, notes: sent.notes }
    take.push({ itemId: item.id, answer: merged[item.id] })
  }

  return { take, conflicts, merged }
}

const conflictAnswer = (conflicts: AnswerConflict[]) =>
  rejected(
    conflicts.length === 1 ? `Someone else answered “${conflicts[0].prompt}” before yours arrived.` : `Someone else answered ${conflicts.length} of these questions before yours arrived.`,
    { conflicts }
  )

const sendAnswers = async (session: FieldSession, payload: any): Promise<SyncAnswer> => {
  const loaded = isId(payload?.inspectionId) ? await loadFieldInspection(session, payload.inspectionId) : null

  if (!loaded) return rejected(NO_INSPECTION)
  if (!OPEN_INSPECTION_STATUSES.includes(loaded.inspection.status)) return rejected(closedMessage(loaded.inspection))
  if (!loaded.canAnswer) return rejected('You no longer have permission to answer this inspection.')

  const { take, conflicts } = compareAnswers(loaded, payload.answers)
  const itemErrors: Record<string, string> = {}

  for (const { itemId, answer } of take) {
    const saved = await saveInspectionItem({ inspectionId: loaded.inspection.id, itemId, responseValue: answer.value || '', notes: answer.notes || '' })

    if ('error' in saved && saved.error) itemErrors[itemId] = saved.error
  }

  if (Object.keys(itemErrors).length) return rejected(Object.values(itemErrors)[0], { itemErrors, conflicts })
  if (conflicts.length) return conflictAnswer(conflicts)

  return { status: 'done', result: { saved: take.length } }
}

const sendCompletion = async (session: FieldSession, payload: any): Promise<SyncAnswer> => {
  const loaded = isId(payload?.inspectionId) ? await loadFieldInspection(session, payload.inspectionId) : null

  if (!loaded) return rejected(NO_INSPECTION)

  const { conflicts, merged, take } = compareAnswers(loaded, payload.answers)

  if (FINISHED_INSPECTION_STATUSES.includes(loaded.inspection.status)) {
    // The first send finished the inspection but died before leaving its receipt.
    if (loaded.inspection.submitted_by === session.userId && !take.length && !conflicts.length) return { status: 'done', result: { message: 'Inspection submitted.' } }

    return rejected(closedMessage(loaded.inspection))
  }

  if (!loaded.canComplete) return rejected('You no longer have permission to complete this inspection.')
  if (conflicts.length) return conflictAnswer(conflicts)

  const done = await completeFieldInspection({
    inspectionId: loaded.inspection.id,
    answers: merged,
    critical: Array.isArray(payload.critical) ? payload.critical.filter(isId) : [],
    signature: typeof payload.signature === 'string' ? payload.signature : null
  })

  if ('error' in done) return rejected(done.error, { itemErrors: done.itemErrors || {} })

  return { status: 'done', result: { message: done.message } }
}

// ---------------------------------------------------------------------------------------------------------------------
// Observations and hazards
// ---------------------------------------------------------------------------------------------------------------------

const sendReport = async (payload: any): Promise<SyncAnswer> => {
  if (!reportQueueable(String(payload?.slug || ''))) return rejected('This type of report has to be sent while you are connected.')
  if (!isId(payload.recordId) || !payload.values || typeof payload.values !== 'object') return rejected('This report could not be read.')

  const sent = await submitFieldReport({ slug: payload.slug, values: payload.values, recordId: payload.recordId })

  if ('error' in sent) return rejected(sent.error)

  // An anonymous report's receipt doesn't say which report it was.
  return { status: 'done', result: payload.values.reporting_mode === 'anonymous' ? { message: 'Report filed.' } : { id: sent.id, message: sent.message } }
}

// ---------------------------------------------------------------------------------------------------------------------

// Truck inspections, forklift checks, supply requests and equipment problems (F7b)
// ---------------------------------------------------------------------------------------------------------------------

const UNREADABLE = 'This could not be read. Delete it and do it again.'
const plain = (value: unknown): value is Record<string, any> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const sendDvir = async (session: FieldSession, payload: any): Promise<SyncAnswer> => {
  if (!session.view.moduleRoutes.has('/fleet')) return rejected('Your company no longer has Fleet, or you no longer have access to it.')
  if (!isId(payload?.dvirId) || !isId(payload.vehicleId) || !plain(payload.input)) return rejected(UNREADABLE)

  const saved = await submitOfficeDvirAction(payload.vehicleId, payload.input as Parameters<typeof submitOfficeDvirAction>[1], payload.dvirId)

  if (!saved.ok) return rejected(saved.error, { errors: saved.errors || {} })

  // The receipt keeps what the result screen shows, not every word of it.
  return { status: 'done', result: { ...saved, defects: saved.defects.map(defect => ({ ...defect, notes: defect.notes.slice(0, 200) })) } }
}

const sendCheck = async (session: FieldSession, payload: any, doneAt: number | null): Promise<SyncAnswer> => {
  if (!session.view.moduleRoutes.has('/forklifts')) return rejected('Your company no longer has Forklifts, or you no longer have access to it.')
  if (!isId(payload?.checkId) || !isId(payload.forkliftId) || !plain(payload.input)) return rejected(UNREADABLE)

  const { operatorPersonnelId, hourMeter, answers, notes } = payload.input

  const saved = await recordCheck(payload.forkliftId, {
    operatorPersonnelId,
    hourMeter,
    answers,
    notes: typeof notes === 'string' ? notes : '',
    id: payload.checkId,
    performedAt: doneAt ? new Date(doneAt).toISOString() : null
  })

  if (saved.error) return rejected(saved.error)

  return { status: 'done', result: { id: saved.id, result: saved.result, outOfService: Boolean(saved.outOfService), defects: saved.defects || 0, message: saved.message } }
}

const sendSupplyRequest = async (payload: any): Promise<SyncAnswer> => {
  if (!isId(payload?.requestId) || !plain(payload.values)) return rejected(UNREADABLE)

  const saved = await submitMyRequest(payload.values, payload.requestId)

  return saved.error ? rejected(saved.error) : { status: 'done', result: { id: saved.id, message: saved.message } }
}

const sendProblem = async (session: FieldSession, payload: any): Promise<SyncAnswer> => {
  if (!isId(payload?.reportId) || !plain(payload.values)) return rejected(UNREADABLE)

  const saved = await submitProblem(session, { reportId: payload.reportId, assetId: payload.assetId, code: payload.code, values: payload.values, photoCount: Number(payload.photoCount) })

  return saved.ok ? { status: 'done', result: saved } : rejected(saved.error, { errors: saved.errors || {} })
}

// ---------------------------------------------------------------------------------------------------------------------

const RECORD_OF: Partial<Record<QueueKind, (payload: any) => { type: string; id: string } | null>> = {
  'form.submit': payload => ({ type: 'form_submission', id: payload.newSubmissionId || payload.submissionId }),
  'inspection.answers': payload => ({ type: 'inspection', id: payload.inspectionId }),
  'inspection.complete': payload => ({ type: 'inspection', id: payload.inspectionId }),
  'observation.report': payload => (payload.values?.reporting_mode === 'anonymous' ? null : { type: 'observation', id: payload.recordId }),
  'dvir.submit': payload => ({ type: 'fleet_dvir', id: payload.dvirId }),
  'forklift.check': payload => ({ type: 'forge_forklift_check', id: payload.checkId }),
  'supply.request': payload => ({ type: 'forge_supply_request', id: payload.requestId }),
  'equipment.problem': payload => ({ type: 'qr_issue_report', id: payload.reportId })
}

const LATE_MS = 5 * 60_000

/**
 * Sends one queued item. `writtenAt` is the phone's clock, kept in the audit log when the item waited. `doneAt` is the
 * same moment by the server's clock: now, less how long the phone says it waited.
 */
export const sendQueued = async (session: FieldSession, item: { id: string; kind: QueueKind; payload: any; writtenAt: number | null; doneAt?: number | null }) => {
  const { id, kind, payload } = item

  return once(session, kind, id, async () => {
    const answer =
      kind === 'form.submit'
        ? await sendForm(session, payload)
        : kind === 'inspection.answers'
          ? await sendAnswers(session, payload)
          : kind === 'inspection.complete'
            ? await sendCompletion(session, payload)
            : kind === 'observation.report'
              ? await sendReport(payload)
              : kind === 'dvir.submit'
                ? await sendDvir(session, payload)
                : kind === 'forklift.check'
                  ? await sendCheck(session, payload, item.doneAt ?? item.writtenAt)
                  : kind === 'supply.request'
                    ? await sendSupplyRequest(payload)
                    : kind === 'equipment.problem'
                      ? await sendProblem(session, payload)
                      : rejected('This could not be read.')

    const record = answer.status === 'done' ? RECORD_OF[kind]?.(payload) : null

    if (record && item.writtenAt && Date.now() - item.writtenAt > LATE_MS) {
      await writeForgeAudit({
        actorUserId: session.userId,
        organizationId: session.organizationId,
        action: 'field_offline.sent_later',
        entityType: record.type,
        entityId: record.id,
        afterValue: { kind, written_on_phone_at: new Date(item.writtenAt).toISOString() }
      }).catch(() => {})
    }

    return answer
  })
}
