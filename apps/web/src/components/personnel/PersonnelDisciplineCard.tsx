import Link from 'next/link'
import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { disciplineAccess, type DisciplinePerson, personDiscipline } from '@/lib/forgeDiscipline'
import {
  DISCIPLINE_ACTIVE_MONTHS,
  disciplineCategoryLabel,
  disciplineTypeLabel,
  isDisciplineCounting
} from '@/lib/forgeDisciplineRules'
import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import { formatDate } from '@/lib/forgeSupplyRules'

/**
 * Port slice 29: disciplinary actions on the personnel page (1.0's panel on the personnel file). Shown only to people
 * whose discipline permission reaches this person; recording needs Manage Disciplinary Actions.
 */
const PersonnelDisciplineCard = async ({
  organizationId,
  userId,
  access,
  person,
  archived
}: {
  organizationId: string
  userId: string
  access: { effective: EffectivePermission[] }
  person: DisciplinePerson
  archived: boolean
}) => {
  const { canView, canManage } = await disciplineAccess({ organizationId, userId, access, person })

  if (!canView) return null
  const { actions, today, impact } = await personDiscipline(organizationId, person.id)

  return (
    <Card data-testid='personnel-discipline'>
      <CardHeader className='flex flex-row items-start justify-between gap-4 space-y-0'>
        <div>
          <CardTitle>Disciplinary actions</CardTitle>
          <CardDescription>
            Each action takes a set number of points off this person&apos;s safety score for {DISCIPLINE_ACTIVE_MONTHS}{' '}
            months from its date. Rescinded and older actions stay on file but don&apos;t count.
          </CardDescription>
        </div>
        {canManage && !archived ? (
          <Button asChild size='sm'>
            <Link href={`/personnel/${person.id}/discipline/new`}>Record action</Link>
          </Button>
        ) : null}
      </CardHeader>
      <CardContent className='flex flex-col gap-3'>
        <p className='text-sm' data-discipline-impact>
          {impact.activeCount ? (
            <>
              <strong>−{impact.deduction} points</strong> from {impact.activeCount} active action
              {impact.activeCount === 1 ? '' : 's'}
            </>
          ) : (
            'No actions count against the safety score.'
          )}
          {impact.totalCount ? ` · ${impact.totalCount} on file` : ''}
        </p>
        {actions.length ? (
          <ul className='flex flex-col divide-y rounded-md border text-sm' data-discipline-list>
            {actions.map(action => {
              const counting = isDisciplineCounting(action, today)

              return (
                <li key={action.id} className='flex flex-wrap items-center justify-between gap-2 px-3 py-2'>
                  <div>
                    <Link
                      href={`/personnel/${person.id}/discipline/${action.id}`}
                      className='font-medium hover:underline'
                    >
                      {disciplineTypeLabel(action.action_type)}
                    </Link>
                    <span className='text-textSecondary'>
                      {' '}
                      · {disciplineCategoryLabel(action.category)} · {formatDate(action.action_date)}
                    </span>
                    <div className='text-textSecondary line-clamp-1'>{action.reason}</div>
                  </div>
                  {action.status === 'rescinded' ? (
                    <Badge variant='outline'>Rescinded</Badge>
                  ) : counting ? (
                    <Badge variant='destructive'>
                      −{action.points} pts until {formatDate(action.counts_until)}
                    </Badge>
                  ) : (
                    <Badge variant='secondary'>
                      {action.action_date > today ? 'Not yet in effect' : 'No longer counts'}
                    </Badge>
                  )}
                </li>
              )
            })}
          </ul>
        ) : (
          <p className='text-textSecondary text-sm'>No disciplinary actions on file.</p>
        )}
      </CardContent>
    </Card>
  )
}

export default PersonnelDisciplineCard
