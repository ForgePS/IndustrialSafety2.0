import { companyTimeZone, loadCraneSettings } from '@/lib/forgeCraneAccess'
import type { CrewIndex } from '@/lib/forgeCraneCrewRules'
import type { QualificationRow, QualificationStanding } from '@/lib/forgeCraneRules'
import { qualificationStanding, todayIn } from '@/lib/forgeCraneRules'

/**
 * Port slice 20: crew qualification standings in the company's time zone with the reminder window. Shared by the crew
 * list, the qualification page, the wallet card, the personnel card and the dashboard so they all agree.
 */
export const crewStandings = async (organizationId: string, rows: (QualificationRow & { id: string })[]) => {
  const [settings, timeZone] = await Promise.all([loadCraneSettings(organizationId), companyTimeZone(organizationId)])
  const today = todayIn(timeZone)

  const standings = new Map<string, QualificationStanding>(rows.map(row => [row.id, qualificationStanding(row, { today, noticeDays: settings.expiry_notice_days })]))

  return { standings, settings, timeZone, today }
}

/** The standing filters offered on the crew list ('current' = may act in the role today). */
export const CREW_STANDING_FILTERS: Record<string, string> = {
  current: 'Can act (qualified or expiring soon)',
  active: 'Qualified',
  expiring: 'Expires soon',
  expired: 'Expired',
  suspended: 'Suspended',
  revoked: 'Revoked',
  due: 'Due for renewal (expired or expiring soon)'
}

export const matchesCrewStanding = (standing: QualificationStanding, filter: string) => {
  if (!filter) return true
  if (filter === 'current') return standing === 'active' || standing === 'expiring'
  if (filter === 'due') return standing === 'expired' || standing === 'expiring'

  return standing === filter
}

export const crewIndexObject = (index: Map<string, Map<string, { id: string; status: string; crane_types: string[] | null; expires_on: string; role: string }>>): CrewIndex =>
  Object.fromEntries([...index.entries()].map(([personId, roles]) => [personId, Object.fromEntries(roles.entries())]))

export type { CrewIndex } from '@/lib/forgeCraneCrewRules'
export { crewStandingFor } from '@/lib/forgeCraneCrewRules'
