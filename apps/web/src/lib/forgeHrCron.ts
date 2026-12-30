import 'server-only'

import { db, type HrFile, type JourneyStep, loadPeople, isCurrent, rpc } from '@/lib/forgeHr'
import { holdersOf, notifyHr, supervisorUser } from '@/lib/forgeHrNotify'
import { fileCategoryLabel } from '@/lib/forgeHrRules'
import { fetchAllRows } from '@/lib/forgeFetchAll'

/**
 * Slice 49: HR's daily run for each company that has opened HR: earned time off is added, finished onboarding steps are
 * closed, and people hear once about steps that are past due and files about to expire.
 */

const runCompany = async (organizationId: string) => {
  const accruals = await rpc<number>('forge_hr_run_accruals', { p_org: organizationId })

  await rpc('forge_hr_sync_steps', { p_org: organizationId })
  const today = await rpc<string>('forge_hr_today', { p_org: organizationId })
  const people = await loadPeople(organizationId)
  const person = (id: string | null) => people.find(item => item.id === id)
  const soon = new Date(Date.parse(today + 'T12:00:00Z') + 30 * 86_400_000).toISOString().slice(0, 10)

  const late = await fetchAllRows<JourneyStep & { journey: { personnel_id: string; status: string } }>(
    () =>
      db()
        .from('forge_hr_journey_steps')
        .select('*, journey:forge_hr_journeys!inner(personnel_id, status)')
        .eq('organization_id', organizationId)
        .eq('status', 'open')
        .eq('journey.status', 'active')
        .is('reminded_at', null)
        .lt('due_on', today)
        .order('id'),
    'Unable to load overdue steps'
  )

  // One notice per person and side (employee, supervisor, HR), however many steps are late.
  const groups = new Map<string, typeof late>()

  for (const step of late)
    groups.set(`${step.journey_id}:${step.owner}`, [...(groups.get(`${step.journey_id}:${step.owner}`) || []), step])

  for (const steps of groups.values()) {
    const first = steps[0]!
    const who = person(first.journey.personnel_id)

    if (!who) continue
    const count = `${steps.length} ${steps.length === 1 ? 'step is' : 'steps are'} past due.`

    await notifyHr({
      organizationId,
      event: 'steps_due',
      resource: { type: 'hr_journey', id: first.journey_id },
      title: first.owner === 'employee' ? 'You have onboarding steps to finish' : `Steps to finish for ${who.name}`,
      body: count,
      link:
        first.owner === 'employee'
          ? '/my-hr'
          : first.owner === 'supervisor'
            ? '/my-team'
            : '/hr/onboarding/' + first.journey_id,
      to:
        first.owner === 'employee'
          ? [who.auth_user_id]
          : first.owner === 'supervisor'
            ? [supervisorUser(people, who)]
            : () => holdersOf(organizationId, 'manage', who),
      actorUserId: null
    })
    await db()
      .from('forge_hr_journey_steps')
      .update({ reminded_at: new Date().toISOString() })
      .eq('organization_id', organizationId)
      .in(
        'id',
        steps.slice(0, 100).map(step => step.id)
      )
  }

  const files = await fetchAllRows<HrFile>(
    () =>
      db()
        .from('forge_hr_files')
        .select('*')
        .eq('organization_id', organizationId)
        .is('archived_at', null)
        .is('expiry_noticed_at', null)
        .not('personnel_id', 'is', null)
        .lte('expires_on', soon)
        .order('id'),
    'Unable to load expiring files'
  )

  let expiring = 0

  for (const file of files) {
    const who = person(file.personnel_id)

    if (who && isCurrent(who)) {
      expiring += 1
      await notifyHr({
        organizationId,
        event: 'file_expiring',
        resource: { type: 'hr_file', id: file.id },
        title: `${who.name}: ${fileCategoryLabel(file.category).toLowerCase()} ${file.expires_on! < today ? 'has expired' : 'expires soon'}`,
        body: `Date: ${file.expires_on}.`,
        link: `/hr/people/${who.id}?tab=files`,
        to: () => holdersOf(organizationId, 'manage', who),
        actorUserId: null
      })
    }

    await db()
      .from('forge_hr_files')
      .update({ expiry_noticed_at: new Date().toISOString() })
      .eq('id', file.id)
      .eq('organization_id', organizationId)
  }

  return { accruals, overdue: groups.size, expiring }
}

export const runHrCron = async () => {
  const companies = await fetchAllRows<{ organization_id: string }>(
    () => db().from('forge_hr_settings').select('organization_id').order('organization_id'),
    'Unable to load companies'
  )

  const total = { companies: 0, accruals: 0, overdue: 0, expiring: 0, failed: 0 }

  for (const { organization_id: id } of companies) {
    try {
      const result = await runCompany(id)

      total.companies += 1
      total.accruals += result.accruals
      total.overdue += result.overdue
      total.expiring += result.expiring
    } catch (error) {
      total.failed += 1
      console.error('[hr] daily run', id, (error as Error).message)
    }
  }

  return total
}
