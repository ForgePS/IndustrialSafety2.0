import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { moveChange, saveChange, startPlanRevision } from '@/app/(back)/food-safety/actions'
import ActionButton from '@/components/food-safety/ActionButton'
import FoodForm from '@/components/food-safety/FoodForm'
import {
  ActivityList,
  Facts,
  FoodHeader,
  Pill,
  RecordLink,
  Section,
  fmtDate,
  fmtTime
} from '@/components/food-safety/ui'
import { foodPage, listActivity, loadChange } from '@/lib/forgeFoodSafety'
import {
  CHANGE_TYPES,
  IMPACT_LEVELS,
  changeStatusLabel,
  changeTypeLabel,
  impactLabel,
  planStatusLabel
} from '@/lib/forgeFoodSafetyRules'

export const metadata: Metadata = { title: 'Change request' }

/** Slice 16: one change request through review, decision, plan revision, implementation and verification. */
const ChangePage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const { organizationId, userId, rights, timeZone } = await foodPage()
  const found = await loadChange(organizationId, rights, id)

  if (!found) notFound()

  const { change, revision, names, canManage, canApprove, canVerify } = found
  const activity = await listActivity(organizationId, 'change', change.id)
  const own = change.requested_by === userId

  return (
    <div className='flex flex-col gap-6'>
      <FoodHeader title={`${change.change_number} · ${change.title}`} current='changes' rights={rights} />
      <Section title='Change' name='change'>
        <Pill status={change.status} label={changeStatusLabel(change.status)} />
        <Facts
          items={[
            ['Type', changeTypeLabel(change.change_type)],
            ['Impact', impactLabel(change.impact)],
            ['Location', change.locations?.name],
            [
              'Plan',
              change.forge_food_plans ? (
                <RecordLink
                  key='p'
                  href={'/food-safety/plans/' + change.forge_food_plans.id}
                >{`${change.forge_food_plans.plan_number} v${change.forge_food_plans.version}`}</RecordLink>
              ) : (
                'None'
              )
            ],
            [
              'Plan revision',
              change.requires_plan_revision ? (
                revision ? (
                  <RecordLink
                    key='r'
                    href={'/food-safety/plans/' + revision.id}
                  >{`v${revision.version} (${planStatusLabel(revision.status)})`}</RecordLink>
                ) : (
                  'Required, not started'
                )
              ) : (
                'Not required'
              )
            ],
            ['Temporary', change.temporary ? 'Until ' + fmtDate(change.expires_on) : 'No'],
            ['Target date', fmtDate(change.target_date)],
            ['Requested by', names.get(change.requested_by) || '—'],
            [
              'Decision',
              change.decided_at
                ? `${changeStatusLabel(change.status === 'rejected' ? 'rejected' : 'approved')} ${fmtTime(change.decided_at, timeZone)} by ${names.get(change.decided_by) || '—'}`
                : '—'
            ],
            [
              'Implemented',
              change.implemented_at
                ? `${fmtTime(change.implemented_at, timeZone)} by ${names.get(change.implemented_by) || '—'}`
                : '—'
            ],
            [
              'Verified',
              change.verified_at
                ? `${fmtTime(change.verified_at, timeZone)} by ${names.get(change.verified_by) || '—'}`
                : '—'
            ],
            ['What changes', change.description],
            ['Why', change.reason],
            ['Hazard / risk assessment', change.risk_assessment],
            ['Decision notes', change.decision_reason],
            ['Verification', change.verification_notes]
          ]}
        />
      </Section>

      <Section title='Next step' name='next'>
        <div className='flex flex-col gap-4'>
          {change.status === 'draft' && canManage ? (
            <>
              <ActionButton action={moveChange.bind(null, change.id, { to: 'submitted' })} label='Submit for review' />
              <details>
                <summary className='text-primary cursor-pointer text-sm'>Edit draft</summary>
                <FoodForm
                  name='change-edit'
                  action={saveChange}
                  values={{ id: change.id }}
                  initial={{
                    title: change.title,
                    changeType: change.change_type,
                    locationId: change.location_id,
                    planId: change.plan_id || '',
                    impact: change.impact,
                    targetDate: change.target_date || '',
                    requiresPlanRevision: change.requires_plan_revision,
                    temporary: change.temporary,
                    expiresOn: change.expires_on || '',
                    description: change.description,
                    reason: change.reason,
                    riskAssessment: change.risk_assessment || ''
                  }}
                  fields={[
                    { name: 'title', label: 'Title', required: true },
                    { name: 'changeType', label: 'Type', type: 'select', required: true, options: CHANGE_TYPES },
                    { name: 'impact', label: 'Impact', type: 'select', required: true, options: IMPACT_LEVELS },
                    { name: 'targetDate', label: 'Target date', type: 'date' },
                    { name: 'requiresPlanRevision', label: 'Plan must be revised', type: 'checkbox' },
                    { name: 'temporary', label: 'Temporary', type: 'checkbox' },
                    { name: 'expiresOn', label: 'Temporary until', type: 'date' },
                    { name: 'description', label: 'What changes', type: 'textarea', required: true },
                    { name: 'reason', label: 'Why', type: 'textarea', required: true },
                    { name: 'riskAssessment', label: 'Hazard / risk assessment', type: 'textarea' }
                  ]}
                />
              </details>
            </>
          ) : null}
          {change.status === 'submitted' && canApprove && !own ? (
            <FoodForm
              name='decide'
              action={moveChange.bind(null, change.id)}
              submitLabel='Record decision'
              columns={1}
              fields={[
                {
                  name: 'to',
                  label: 'Decision',
                  type: 'select',
                  required: true,
                  emptyLabel: 'Pick',
                  options: [
                    { key: 'approved', label: 'Approve' },
                    { key: 'rejected', label: 'Reject' },
                    { key: 'draft', label: 'Send back to draft' }
                  ]
                },
                { name: 'reason', label: 'Notes', type: 'textarea', help: 'Required to reject or send back.' }
              ]}
            />
          ) : null}
          {change.status === 'submitted' && own ? (
            <p className='text-textSecondary text-sm'>Waiting for someone else with approve permission to decide.</p>
          ) : null}
          {change.status === 'approved' && change.requires_plan_revision && !revision && canManage ? (
            <ActionButton action={startPlanRevision.bind(null, change.id)} label='Start plan revision' />
          ) : null}
          {change.status === 'approved' &&
          change.requires_plan_revision &&
          revision &&
          revision.status !== 'approved' ? (
            <p className='text-sm'>
              Revise <RecordLink href={'/food-safety/plans/' + revision.id}>{`version ${revision.version}`}</RecordLink>{' '}
              and get it approved; then the change can be implemented.
            </p>
          ) : null}
          {change.status === 'approved' &&
          canManage &&
          (!change.requires_plan_revision || revision?.status === 'approved') ? (
            <ActionButton
              action={moveChange.bind(null, change.id, { to: 'implemented' })}
              label='Mark implemented'
              confirm='Mark this change implemented?'
            />
          ) : null}
          {change.status === 'implemented' && canVerify && change.implemented_by !== userId ? (
            <FoodForm
              name='verify-change'
              action={moveChange.bind(null, change.id)}
              values={{ to: 'verified' }}
              submitLabel='Verify and close'
              columns={1}
              fields={[{ name: 'reason', label: 'How it was verified as effective', type: 'textarea', required: true }]}
            />
          ) : null}
          {['draft', 'submitted', 'approved'].includes(change.status) && canManage ? (
            <details>
              <summary className='text-textSecondary cursor-pointer text-sm'>Cancel this change</summary>
              <FoodForm
                name='cancel-change'
                action={moveChange.bind(null, change.id)}
                values={{ to: 'canceled' }}
                submitLabel='Cancel change'
                destructive
                columns={1}
                fields={[{ name: 'reason', label: 'Reason', type: 'textarea', required: true }]}
              />
            </details>
          ) : null}
        </div>
      </Section>

      <Section title='Activity' name='activity'>
        <ActivityList items={activity} timeZone={timeZone} />
      </Section>
    </div>
  )
}

export default ChangePage
