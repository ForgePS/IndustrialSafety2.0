import 'server-only'

import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import {
  db,
  hrRights,
  type LeaveRequest,
  listLeave,
  listReviews,
  loadPeople,
  peopleUnder,
  reaches
} from '@/lib/forgeHr'
import { fetchAllRows } from '@/lib/forgeFetchAll'

/** Slice 49: HR's lines on the home dashboard. Each is null when the person has no part in it. */
export const hrDashboardCounts = async ({
  organizationId,
  userId,
  access
}: {
  organizationId: string
  userId: string
  access: { effective: EffectivePermission[] }
}) => {
  const rights = await hrRights(organizationId, userId, access)
  const staff = Boolean(rights.timeOff)

  if (!rights.self && !rights.team && !staff && !rights.cases) return null

  const { data: me } = await db()
    .from('forge_personnel')
    .select('id')
    .eq('organization_id', organizationId)
    .eq('auth_user_id', userId)
    .is('archived_at', null)
    .limit(1)
    .maybeSingle()

  const mine = (me?.id as string) || null
  const pending: LeaveRequest[] = staff || rights.team ? await listLeave(organizationId, { status: ['pending'] }) : []

  // People are only needed to work out whose requests these are.
  const people = pending.length ? await loadPeople(organizationId) : []
  const team = rights.team ? peopleUnder(people, mine) : new Set<string>()

  const requests = pending.filter(request => {
    const person = people.find(item => item.id === request.personnel_id)

    return Boolean(person) && person!.id !== mine && (team.has(person!.id) || reaches(rights.timeOff, person))
  })

  const [steps, reviews, cases] = await Promise.all([
    rights.self && mine
      ? db()
          .from('forge_hr_journey_steps')
          .select('id, journey:forge_hr_journeys!inner(personnel_id, status)', { count: 'exact', head: true })
          .eq('organization_id', organizationId)
          .eq('owner', 'employee')
          .eq('status', 'open')
          .eq('journey.personnel_id', mine)
          .eq('journey.status', 'active')
      : null,
    mine ? listReviews(organizationId) : [],
    rights.cases
      ? fetchAllRows<any>(
          () =>
            db()
              .from('forge_hr_cases')
              .select('id, location_id, people:forge_hr_case_people(personnel_id, role)')
              .eq('organization_id', organizationId)
              .eq('status', 'open')
              .order('id'),
          'Unable to load HR cases'
        )
      : []
  ])

  const toWrite = reviews.filter(
    review => rights.team && review.reviewer_id === mine && review.status === 'manager'
  ).length

  const toAnswer = reviews.filter(
    review => rights.self && review.personnel_id === mine && (review.status === 'self' || review.status === 'shared')
  ).length

  return {
    requests: staff || team.size ? requests.length : null,
    requestsHref: staff ? '/hr/time-off' : '/my-team',
    mySteps: steps ? steps.count || 0 : null,
    reviews: mine ? toWrite + toAnswer : null,
    reviewsHref: toAnswer || !toWrite ? '/my-hr' : '/my-team',
    cases: rights.cases
      ? cases.filter(
          item =>
            (rights.cases!.locations === null || reaches(rights.cases, item)) &&
            !item.people.some((person: any) => person.role === 'about' && person.personnel_id === mine)
        ).length
      : null
  }
}
