import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { createServiceRoleClient } from '@repo/supabase/server'

import CraneIncidentLinks from '@/components/cranes/CraneIncidentLinks'
import CraneTabs from '@/components/cranes/CraneTabs'
import QualificationStatusButtons from '@/components/cranes/QualificationStatusButtons'
import { formatWhen } from '@/components/permits/format'
import { craneRights, loadActivity, loadQualification, locationNames, personnelNames, rightsAt, userNameMap } from '@/lib/forgeCraneAccess'
import { crewStandings } from '@/lib/forgeCraneCrew'
import { BASIS_LABELS, CRANE_TYPES, daysBetween, formatDate, QUALIFICATION_STANDING_LABELS, qualificationActions, qualificationTone, ROLE_LABELS } from '@/lib/forgeCraneRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Crane crew qualification' }

const ACTIVITY_LABELS: Record<string, string> = {
  qualified: 'Qualified',
  renewed: 'Renewed',
  suspended: 'Suspended',
  reinstated: 'Reinstated',
  revoked: 'Revoked',
  incident_linked: 'Incident linked',
  incident_unlinked: 'Incident unlinked'
}

const Detail = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div>
    <dt className='text-textSecondary text-xs font-semibold uppercase'>{label}</dt>
    <dd className='mt-1 whitespace-pre-wrap text-sm'>{children || <span className='text-textSecondary'>None</span>}</dd>
  </div>
)

/** Port slice 20: one crew qualification: standing, certificate or evaluation, status actions, renewal, incidents and history. */
const QualificationPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const context = await requireTenantPermission('cranes.view')
  const organizationId = context.activeOrganization.id
  const rights = await craneRights(organizationId, context.user.id, context.access)
  const qualification = await loadQualification(organizationId, rights, id)

  if (!qualification) notFound()

  const here = rightsAt(rights, qualification.person.locationId)

  const isSelf = await (async () => {
    const { data } = await (createServiceRoleClient() as any).from('forge_personnel').select('auth_user_id').eq('id', qualification.personnel_id).maybeSingle()

    return Boolean(data?.auth_user_id) && data.auth_user_id === context.user.id
  })()

  const canQualify = here.qualify && !isSelf
  const actions = canQualify ? qualificationActions(qualification) : []

  const [{ standings, settings, timeZone, today }, activity, locations] = await Promise.all([
    crewStandings(organizationId, [qualification]),
    loadActivity({ qualificationId: qualification.id }),
    locationNames(organizationId)
  ])

  const standing = standings.get(qualification.id) || 'none'

  const [users, people] = await Promise.all([
    userNameMap([qualification.qualified_by, (qualification as any).suspended_by, (qualification as any).revoked_by, ...activity.map(row => row.actor_user_id)]),
    personnelNames(organizationId, [qualification.evaluator_personnel_id])
  ])

  const user = (value: string | null | undefined) => (value ? users.get(value) || 'Unknown user' : '')
  const left = daysBetween(today, qualification.expires_on)
  const roleLabel = ROLE_LABELS[qualification.role]
  const certification = qualification.basis === 'certification'

  return (
    <div className='flex flex-col gap-6' data-qualification-page={qualification.person.name}>
      <div className='flex flex-wrap items-start justify-between gap-4'>
        <div>
          <Link href='/cranes/crew' className='text-primary text-sm hover:underline'>
            ← Qualified crew
          </Link>
          <h1 className='text-textPrimary mt-1 text-3xl font-bold'>{qualification.person.name}</h1>
          <div className='mt-2 flex flex-wrap items-center gap-3 text-sm'>
            <span className='font-semibold' data-qualification-role={qualification.role}>
              {roleLabel}
            </span>
            <Badge variant={qualificationTone(standing)} data-qualification-standing={standing}>
              {QUALIFICATION_STANDING_LABELS[standing]}
            </Badge>
            <span className='text-textSecondary'>
              {qualification.person.employeeNumber ? `${qualification.person.employeeNumber} · ` : ''}
              {locations.get(qualification.person.locationId || '') || 'No location'}
            </span>
            <Link href={`/personnel/${qualification.personnel_id}`} className='text-primary hover:underline'>
              Personnel record
            </Link>
          </div>
        </div>
        <div className='flex flex-wrap gap-2'>
          <Button asChild variant='outline'>
            <Link href={`/cranes/crew/${qualification.id}/card`} data-wallet-card>
              Wallet card
            </Link>
          </Button>
          {canQualify ? (
            <Button asChild>
              <Link href={`/cranes/crew/${qualification.id}/renew`} data-renew-qualification>
                {qualification.status === 'revoked' ? 'Qualify again' : 'Renew'}
              </Link>
            </Button>
          ) : null}
        </div>
      </div>
      <CraneTabs active='crew' canManage={Boolean(rights.manage)} />

      {qualification.status === 'revoked' ? (
        <p className='border-error text-error rounded-md border p-3 text-sm font-semibold' data-qualification-revoked>
          Revoked {formatWhen(qualification.revoked_at, timeZone)}
          {(qualification as any).revoked_by ? ` by ${user((qualification as any).revoked_by)}` : ''}: {qualification.revoke_reason}
        </p>
      ) : null}
      {qualification.status === 'suspended' ? (
        <p className='border-error text-error rounded-md border p-3 text-sm font-semibold' data-qualification-suspended>
          Suspended {formatWhen(qualification.suspended_at, timeZone)}
          {(qualification as any).suspended_by ? ` by ${user((qualification as any).suspended_by)}` : ''}: {qualification.suspend_reason}
        </p>
      ) : null}
      {standing === 'expired' ? (
        <p className='border-error text-error rounded-md border p-3 text-sm font-semibold' data-qualification-expired>
          The qualification expired on {formatDate(qualification.expires_on)}. Renew it before the person is named on a lift.
        </p>
      ) : null}
      {standing === 'expiring' ? (
        <p className='border-warning text-warning rounded-md border p-3 text-sm' data-qualification-expiring>
          Renewal due by {formatDate(qualification.expires_on)} ({left === 0 ? 'today' : `${left} day${left === 1 ? '' : 's'}`}).
        </p>
      ) : null}

      {actions.length ? (
        <Card>
          <CardHeader>
            <CardTitle>Qualification status</CardTitle>
          </CardHeader>
          <CardContent>
            <QualificationStatusButtons qualificationId={qualification.id} actions={actions} />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{certification ? 'Certification and evaluation' : 'Evaluation'}</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className='grid gap-4 md:grid-cols-3'>
            {qualification.role === 'operator' ? (
              <Detail label='Crane types'>
                <ul data-qualification-types>
                  {(qualification.crane_types || []).map(type => (
                    <li key={type}>{CRANE_TYPES[type] || type}</li>
                  ))}
                </ul>
              </Detail>
            ) : null}
            <Detail label='Basis'>{BASIS_LABELS[qualification.basis] || qualification.basis}</Detail>
            {certification ? (
              <>
                <Detail label='Certifying body'>{qualification.certifying_body}</Detail>
                <Detail label='Certificate number'>
                  <span data-qualification-certificate>{qualification.certificate_number}</span>
                </Detail>
                <Detail label='Issued'>{formatDate(qualification.issued_on)}</Detail>
              </>
            ) : null}
            {qualification.evaluated_on || qualification.evaluator_name ? (
              <>
                <Detail label='Evaluated'>{formatDate(qualification.evaluated_on)}</Detail>
                <Detail label='Evaluator'>{qualification.evaluator_name || people.get(qualification.evaluator_personnel_id || '') || ''}</Detail>
              </>
            ) : null}
            <Detail label='Expires'>
              <span data-qualification-expires={qualification.expires_on}>{formatDate(qualification.expires_on)}</span>
              {!certification ? <span className='text-textSecondary'> (at most {settings.employer_qualification_months} months after the evaluation)</span> : null}
            </Detail>
            <Detail label='Qualified'>{`${user(qualification.qualified_by) || 'Unknown'}, ${formatWhen(qualification.qualified_at, timeZone)}`}</Detail>
            <Detail label='Restrictions'>
              <span data-qualification-restrictions>{qualification.restrictions}</span>
            </Detail>
            <Detail label='Notes'>{qualification.notes}</Detail>
          </dl>
        </CardContent>
      </Card>

      <CraneIncidentLinks organizationId={organizationId} subject={{ column: 'qualification_id', id: qualification.id }} canEdit={here.manage || here.approve || here.qualify} title='Incidents' />

      <Card>
        <CardHeader>
          <CardTitle>History</CardTitle>
        </CardHeader>
        <CardContent>
          {activity.length ? (
            <ul className='flex flex-col gap-1 text-sm' data-qualification-history>
              {activity.map(row => (
                <li key={row.id}>
                  <span className='text-textSecondary'>{formatWhen(row.created_at, timeZone)}</span> · {row.actor_name || user(row.actor_user_id) || 'System'} ·{' '}
                  <span className='font-medium'>{ACTIVITY_LABELS[row.action] || row.action.replace(/_/g, ' ')}</span>
                  {row.message ? `: ${row.message}` : ''}
                </li>
              ))}
            </ul>
          ) : (
            <p className='text-textSecondary text-sm'>Nothing yet.</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default QualificationPage
