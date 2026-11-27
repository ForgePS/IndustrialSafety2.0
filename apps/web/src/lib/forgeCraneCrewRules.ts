import type { QualificationStanding } from '@/lib/forgeCraneRules'
import { qualificationStanding } from '@/lib/forgeCraneRules'

/** Port slice 20: crew standing rules with no server imports, for client components and the server alike. */

/** Plain-object form of qualificationIndex for client components: person → role → row. */
export type CrewIndex = Record<string, Record<string, { id: string; status: string; crane_types: string[] | null; expires_on: string; role: string }>>

/**
 * A person's standing for a lift role: the qualification's standing on the lift date, and for operators whether it
 * covers the crane type. The database (forge_crane_qualification_problem) gives the authoritative answer.
 */
export const crewStandingFor = (
  index: CrewIndex,
  personId: string | null | undefined,
  role: 'operator' | 'rigger' | 'signal_person',
  { on, noticeDays, craneType }: { on: string; noticeDays: number; craneType?: string | null }
): { standing: QualificationStanding; wrongType: boolean; qualificationId: string | null } => {
  if (!personId) return { standing: 'none', wrongType: false, qualificationId: null }
  const row = index[personId]?.[role]

  if (!row) return { standing: 'none', wrongType: false, qualificationId: null }
  const standing = qualificationStanding(row, { today: on, noticeDays })
  const wrongType = role === 'operator' && Boolean(craneType) && !(row.crane_types || []).includes(craneType as string)

  return { standing, wrongType, qualificationId: row.id }
}
