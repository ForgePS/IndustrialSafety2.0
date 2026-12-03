import Link from 'next/link'
import { Badge } from '@repo/ui/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { craneRights, qualificationsForPerson, rightsAt } from '@/lib/forgeCraneAccess'
import { crewStandings } from '@/lib/forgeCraneCrew'
import { CRANE_TYPES, formatDate, QUALIFICATION_STANDING_LABELS, qualificationTone, ROLE_LABELS } from '@/lib/forgeCraneRules'
import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'

/**
 * Port slice 20: the person's crane crew qualifications on their personnel page (operator, rigger, signal person), with
 * standing and expiry. Shown only when the viewer's cranes grant covers the person's location and the person has one.
 */
const PersonnelCraneCard = async ({
  organizationId,
  userId,
  access,
  personnelId,
  locationId
}: {
  organizationId: string
  userId: string
  access: { effective: EffectivePermission[] }
  personnelId: string
  locationId: string | null
}) => {
  if (!access.effective.some(item => item.permissionKey.startsWith('cranes.') && item.allowed)) return null

  const rights = await craneRights(organizationId, userId, access)

  if (!rightsAt(rights, locationId).view) return null

  const qualifications = await qualificationsForPerson(organizationId, personnelId)

  if (!qualifications.length) return null

  const { standings } = await crewStandings(organizationId, qualifications)

  return (
    <Card data-testid='personnel-crane-card'>
      <CardHeader className='flex flex-row items-center justify-between gap-2'>
        <CardTitle>Crane crew qualifications</CardTitle>
        <Link href='/cranes/crew' className='text-primary text-sm hover:underline'>
          Qualified crew
        </Link>
      </CardHeader>
      <CardContent>
        <ul className='flex flex-col gap-2 text-sm'>
          {qualifications.map(row => {
            const standing = standings.get(row.id) || 'none'

            return (
              <li key={row.id} className='flex flex-wrap items-center gap-3' data-personnel-crane-row={row.role}>
                <Link href={`/cranes/crew/${row.id}`} className='text-primary font-medium hover:underline' data-personnel-crane-link>
                  {ROLE_LABELS[row.role]}
                </Link>
                <Badge variant={qualificationTone(standing)} data-crew-standing={standing}>
                  {QUALIFICATION_STANDING_LABELS[standing]}
                </Badge>
                {row.crane_types?.length ? <span>{row.crane_types.map(type => CRANE_TYPES[type] || type).join(', ')}</span> : null}
                <span className='text-textSecondary'>Expires {formatDate(row.expires_on)}</span>
              </li>
            )
          })}
        </ul>
      </CardContent>
    </Card>
  )
}

export default PersonnelCraneCard
