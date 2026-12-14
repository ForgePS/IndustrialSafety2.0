import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Badge } from '@repo/ui/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { DisciplineForm, RescindForm } from '@/components/personnel/DisciplineForms'
import RecordEvidencePanel from '@/components/workflow/RecordEvidencePanel'
import { disciplineAccess, disciplineToday, loadDisciplinaryAction, loadDisciplinePerson } from '@/lib/forgeDiscipline'
import { disciplineCategoryLabel, disciplineTypeLabel, isDisciplineCounting } from '@/lib/forgeDisciplineRules'
import { listRecordEvidence } from '@/lib/forgeEvidence'
import { personnelDisplayName } from '@/lib/forgePersonnelStructure'
import { userNames } from '@/lib/forgeSupplyAccess'
import { formatDate } from '@/lib/forgeSupplyRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Disciplinary Action' }

const isUuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)

const Fact = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div>
    <dt className='text-textSecondary text-xs uppercase'>{label}</dt>
    <dd className='text-sm'>{children || '—'}</dd>
  </div>
)

/**
 * Port slice 29: one disciplinary action, with its signed write-ups (record evidence). People who manage disciplinary
 * actions for this person can edit it while it is active, or rescind it with a reason.
 */
const DisciplineActionPage = async ({ params }: { params: Promise<{ id: string; actionId: string }> }) => {
  const context = await requireTenantPermission('personnel.view')
  const { id, actionId } = await params
  const organizationId = context.activeOrganization.id

  if (!isUuid(id) || !isUuid(actionId)) notFound()
  const person = await loadDisciplinePerson(organizationId, id)

  if (!person) notFound()
  const { canView, canManage } = await disciplineAccess({ organizationId, userId: context.user.id, access: context.access, person })

  if (!canView) notFound()
  const action = await loadDisciplinaryAction(organizationId, id, actionId)

  if (!action) notFound()

  const [today, evidence, users] = await Promise.all([
    disciplineToday(organizationId),
    listRecordEvidence({ organizationId, resourceType: 'disciplinary_action', resourceId: action.id }),
    userNames([action.created_by || '', action.rescinded_by || ''])
  ])

  const editable = canManage && action.status === 'active' && !person.archived_at
  const counting = isDisciplineCounting(action, today)

  return (
    <div className='flex flex-col gap-6'>
      <div className='flex flex-wrap items-start justify-between gap-4'>
        <div>
          <Link href={'/personnel/' + id} className='text-textSecondary text-sm hover:underline'>
            ← {personnelDisplayName(person as any)}
          </Link>
          <h1 className='text-2xl font-semibold'>{disciplineTypeLabel(action.action_type)}</h1>
          <p className='text-textSecondary text-sm'>
            {disciplineCategoryLabel(action.category)} · {formatDate(action.action_date)}
          </p>
        </div>
        <div className='flex items-center gap-2' data-discipline-status>
          {action.status === 'rescinded' ? (
            <Badge variant='outline'>Rescinded</Badge>
          ) : counting ? (
            <Badge variant='destructive'>
              −{action.points} pts until {formatDate(action.counts_until)}
            </Badge>
          ) : (
            <Badge variant='secondary'>{action.action_date > today ? 'Not yet in effect' : 'No longer counts'}</Badge>
          )}
          {editable ? <RescindForm personnelId={id} actionId={action.id} /> : null}
        </div>
      </div>
      <Card>
        <CardContent className='pt-6'>
          <dl className='grid gap-4 sm:grid-cols-4' data-discipline-details>
            <Fact label='Points'>{action.points}</Fact>
            <Fact label='Counts until'>{formatDate(action.counts_until)}</Fact>
            <Fact label='Issued by'>{action.issued_by_name}</Fact>
            <Fact label='Recorded by'>{users.get(action.created_by || '') || (action.created_by ? '' : 'Forge 1.0')}</Fact>
          </dl>
          <div className='mt-4'>
            <p className='text-textSecondary text-xs uppercase'>Reason</p>
            <p className='whitespace-pre-wrap text-sm'>{action.reason}</p>
          </div>
          {action.details ? (
            <div className='mt-4'>
              <p className='text-textSecondary text-xs uppercase'>Details</p>
              <p className='whitespace-pre-wrap text-sm'>{action.details}</p>
            </div>
          ) : null}
          {action.status === 'rescinded' ? (
            <div className='mt-4' data-rescinded>
              <p className='text-textSecondary text-xs uppercase'>
                Rescinded {formatDate(action.rescinded_at)}
                {action.rescinded_by ? ` by ${users.get(action.rescinded_by) || 'someone'}` : ''}
              </p>
              <p className='whitespace-pre-wrap text-sm'>{action.rescinded_reason}</p>
            </div>
          ) : null}
        </CardContent>
      </Card>
      <RecordEvidencePanel resourceType='disciplinary_action' resourceId={action.id} evidence={evidence} canUpload={editable} />
      {editable ? (
        <Card>
          <CardHeader>
            <CardTitle className='text-lg'>Edit</CardTitle>
          </CardHeader>
          <CardContent>
            <DisciplineForm
              personnelId={id}
              actionId={action.id}
              initial={{
                action_type: action.action_type,
                category: action.category,
                action_date: action.action_date,
                reason: action.reason,
                details: action.details || '',
                issued_by_name: action.issued_by_name || ''
              }}
            />
          </CardContent>
        </Card>
      ) : null}
    </div>
  )
}

export default DisciplineActionPage
