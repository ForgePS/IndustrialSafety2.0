import Link from 'next/link'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { ExpiryBadge } from '@/components/supplies/SupplyBadges'
import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import {
  companyTimeZone,
  covers,
  itemLabels,
  listAssignments,
  listIssues,
  loadSupplySettings,
  supplyRights,
  viewGrant
} from '@/lib/forgeSupplyAccess'
import { formatDate, formatQuantity, replacementState, todayIn } from '@/lib/forgeSupplyRules'

/**
 * Port slice 28d: the PPE a person holds and their recent supply issues, on their personnel page (1.0 showed the same
 * on the employee profile). Shown only when the viewer's supplies grant covers the person's location and there is
 * something to show.
 */
const PersonnelSupplyCard = async ({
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
  if (!access.effective.some(item => item.permissionKey.startsWith('supplies.') && item.allowed)) return null

  const rights = await supplyRights(organizationId, userId, access)
  const grant = viewGrant(rights)

  if (!grant || (locationId && !covers(grant, locationId))) return null

  const [assignments, issues, settings, timeZone] = await Promise.all([
    listAssignments(organizationId, grant, { personnelId }),
    listIssues(organizationId, grant, { personnelId, limit: 5 }),
    loadSupplySettings(organizationId),
    companyTimeZone(organizationId)
  ])

  if (!assignments.length && !issues.length) return null

  const today = todayIn(timeZone)

  const names = await itemLabels(
    organizationId,
    assignments.map(row => row.item_id),
    assignments.map(row => row.variant_id || '')
  )

  const rows = [...assignments].sort((a, b) =>
    (a.replacement_due_on || '9999').localeCompare(b.replacement_due_on || '9999')
  )

  return (
    <Card data-testid='personnel-supply-card'>
      <CardHeader className='flex flex-row items-center justify-between gap-2'>
        <CardTitle>Safety supplies</CardTitle>
        <Link href={`/supplies/assignments?person=${personnelId}`} className='text-primary text-sm hover:underline'>
          All PPE assigned
        </Link>
      </CardHeader>
      <CardContent className='flex flex-col gap-4 text-sm'>
        {rows.length ? (
          <div className='flex flex-col gap-2'>
            <h3 className='font-medium'>PPE held</h3>
            <ul className='flex flex-col gap-2'>
              {rows.map(row => (
                <li
                  key={row.id}
                  className='flex flex-wrap items-center gap-3'
                  data-personnel-supply-assignment={row.id}
                >
                  <span className='font-medium'>
                    {names.items.get(row.item_id) || 'Item'}
                    {row.variant_id && names.variants.get(row.variant_id)
                      ? `, ${names.variants.get(row.variant_id)}`
                      : ''}
                  </span>
                  <span className='text-textSecondary'>
                    {formatQuantity(row.quantity)} since {formatDate(row.issued_on)}
                  </span>
                  {row.replacement_due_on ? (
                    <ExpiryBadge
                      state={replacementState(row.replacement_due_on, today, settings.ppe_replacement_warning_days)}
                      label={`Replace ${formatDate(row.replacement_due_on)}`}
                    />
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {issues.length ? (
          <div className='flex flex-col gap-2'>
            <h3 className='font-medium'>Recent issues</h3>
            <ul className='flex flex-col gap-1'>
              {issues.map(issue => (
                <li key={issue.id} className='flex flex-wrap items-center gap-3' data-personnel-supply-issue={issue.id}>
                  <Link href={`/supplies/issues/${issue.id}`} className='text-primary hover:underline'>
                    {issue.issue_number}
                  </Link>
                  <span className='text-textSecondary'>{formatDate(todayIn(timeZone, new Date(issue.issued_at)))}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </CardContent>
    </Card>
  )
}

export default PersonnelSupplyCard
