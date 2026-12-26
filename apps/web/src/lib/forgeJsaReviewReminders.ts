import { isTenantFeatureAvailable } from '@/lib/forgeFeatureAvailability'
import { selectAllPages, selectInChunks } from '@/lib/forgeInChunks'
import { db } from '@/lib/forgeJsaAccess'
import { getJsaSettings } from '@/lib/forgeJsaManagement'
import { jsaPermissionHolders, queueJsaNotices, type JsaAccessCache } from '@/lib/forgeJsaNotify'
import { jsaReviewNotice, type JsaReviewRow } from '@/lib/forgeJsaWorkflowRules'

/**
 * Review reminders for JSAs in field use (the daily job behind /api/jsa/cron). Each active JSA whose review is due
 * within the company's "due soon" window, or overdue, tells its owner (its author when it has no owner), its
 * responsible supervisor, and the safety managers (jsa_jha.approve) whose scope covers it. Once per JSA, review date,
 * kind and person: the notice's dedupe key carries all four, so running the job again sends nothing twice, and a new
 * review date starts over.
 */

type DueJsa = JsaReviewRow & { organization_id: string; owner_user_id: string | null; created_by: string | null; supervisor_personnel_id: string | null }

const DAY = 86_400_000

const activeJsas = (columns: string) =>
  db().from('forge_jsas').select(columns).eq('status', 'active').eq('is_template', false).is('archived_at', null).not('review_due_at', 'is', null)

export const queueJsaReviewReminders = async (organizationId: string, now = new Date()) => {
  const { review_due_soon_days: dueSoonDays } = await getJsaSettings(organizationId)
  const until = new Date(now.getTime() + dueSoonDays * DAY).toISOString()

  const { data, error } = await selectAllPages<any>((from, to) =>
    activeJsas(
      'id, organization_id, jsa_number, title, revision_label, review_due_at, owner_user_id, created_by, supervisor_personnel_id, prepared_by_personnel_id, location_id, division_id, department_id'
    )
      .eq('organization_id', organizationId)
      .lte('review_due_at', until)
      .order('id')
      .range(from, to)
  )

  if (error) throw new Error('Unable to load JSAs due for review: ' + error.message)

  const due = ((data || []) as DueJsa[]).flatMap(jsa => {
    const notice = jsaReviewNotice(jsa, now, dueSoonDays)

    return notice ? [{ jsa, notice }] : []
  })

  if (!due.length) return { due: 0, queued: 0 }

  const supervisorIds = [...new Set(due.map(item => item.jsa.supervisor_personnel_id).filter((id): id is string => Boolean(id)))]

  const { data: supervisors, error: supervisorError } = await selectInChunks<any>(supervisorIds, chunk =>
    db().from('forge_personnel').select('id, auth_user_id').eq('organization_id', organizationId).in('id', chunk)
  )

  if (supervisorError) throw new Error('Unable to load JSA supervisors: ' + supervisorError.message)

  const loginOf = new Map<string, string | null>((supervisors || []).map((row: any) => [row.id, row.auth_user_id]))

  // One person's access is read once per run, not once per JSA.
  const cache: JsaAccessCache = new Map()
  let queued = 0
  let failures = 0

  for (const { jsa, notice } of due) {
    try {
      const managers = await jsaPermissionHolders(organizationId, 'jsa_jha.approve', jsa, cache)
      const supervisor = jsa.supervisor_personnel_id ? loginOf.get(jsa.supervisor_personnel_id) : null
      const recipients = [...new Set([jsa.owner_user_id || jsa.created_by, supervisor, ...managers].filter((id): id is string => Boolean(id)))]

      queued += await queueJsaNotices(
        organizationId,
        jsa.id,
        recipients.map(userId => ({ userId, kind: notice.kind, dedupeKey: notice.dedupeKey + ':' + userId, title: notice.title, body: notice.body, link: '/jsas/' + jsa.id })),
        null
      )
    } catch (failure) {
      failures += 1
      console.error('[jsa] review reminder', jsa.id, (failure as Error).message)
    }
  }

  return { due: due.length, queued, ...(failures ? { failures } : {}) }
}

/** The scheduled job: every organization with JSAs in field use that have a review date. */
export const runJsaCron = async ({ now = new Date() }: { now?: Date } = {}) => {
  const { data, error } = await selectAllPages<any>((from, to) => activeJsas('id, organization_id').order('organization_id').order('id').range(from, to))

  if (error) throw new Error('Unable to load JSA organizations: ' + error.message)

  const organizationIds = [...new Set<string>((data || []).map((row: any) => row.organization_id))]
  const results = []

  for (const organizationId of organizationIds) {
    try {
      if (!(await isTenantFeatureAvailable({ organizationId, featureKey: 'jsa_jha' }))) {
        results.push({ organizationId, skipped: 'JSA / JHA is not turned on.' })
        continue
      }

      results.push({ organizationId, ...(await queueJsaReviewReminders(organizationId, now)) })
    } catch (failure) {
      console.error('[jsa] cron', organizationId, (failure as Error).message)
      results.push({ organizationId, error: (failure as Error).message })
    }
  }

  return { checked: organizationIds.length, results }
}
