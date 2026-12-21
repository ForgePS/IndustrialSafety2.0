'use server'

import { randomUUID } from 'node:crypto'

import { revalidatePath } from 'next/cache'

import { addCorrectiveActionComment, submitCorrectiveActionForVerification } from '@/app/(back)/corrective-actions/actions'
import { performTransactionalCapaUpdate } from '@/lib/forgeCapaWorkflowSync'
import { fieldSession } from '@/lib/forgeField'
import { loadFieldAction } from '@/lib/forgeFieldActions'
import { fieldActionPath, validateCompletionNote } from '@/lib/forgeFieldRules'

/** Field slice F3: an update on a corrective action (the desktop comment action, with its view scope check). */
export const addFieldActionUpdate = async ({ actionId, text }: { actionId: string; text: string }) => {
  const result = await addCorrectiveActionComment({ correctiveActionId: actionId, comment: String(text || '').slice(0, 4000) })

  if ('error' in result && result.error) return { error: result.error }

  revalidatePath(fieldActionPath(actionId))

  return { ok: true as const }
}

/**
 * Field slice F3: mark a corrective action complete. The note is posted as an update; when the action has no plan
 * yet it also becomes the plan (one field, through the CAPA's own transactional update, with edit permission).
 * Then the desktop's submit for verification runs, with its checks (owner, due date, root cause when required).
 */
export const completeFieldAction = async ({ actionId, note }: { actionId: string; note: string }) => {
  const session = await fieldSession()

  if (!session?.allowed) return { error: 'You must be signed in to the Field app.' }

  const invalid = validateCompletionNote(note)

  if (invalid) return { error: invalid }

  const loaded = await loadFieldAction(session, actionId)

  if (!loaded) return { error: 'Corrective action not found.' }
  if (!loaded.canComplete) return { error: 'You cannot complete this corrective action.' }

  const text = note.trim()

  if (loaded.needsPlan) {
    const updated = await performTransactionalCapaUpdate({
      organizationId: session.organizationId,
      capaId: actionId,
      expectedRowVersion: Number(loaded.action.row_version),
      expectedStatus: loaded.action.status,
      actorUserId: session.userId,
      fields: { action_plan: text },
      idempotencyKey: `field-complete-plan-${actionId}-${randomUUID()}`
    })

    if (updated.error) return { error: updated.conflict ? 'This action changed. Refresh and try again.' : updated.error }
  }

  const comment = await addCorrectiveActionComment({ correctiveActionId: actionId, comment: `Completed in the Field app: ${text}` })

  if ('error' in comment && comment.error) return { error: comment.error }

  const submitted = await submitCorrectiveActionForVerification(actionId)

  if ('error' in submitted && submitted.error) return { error: submitted.error }

  revalidatePath(fieldActionPath(actionId))
  revalidatePath('/field/actions')

  return { ok: true as const }
}
