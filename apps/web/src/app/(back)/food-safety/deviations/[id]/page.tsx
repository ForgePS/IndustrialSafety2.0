import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { closeDeviation, correctDeviation, reopenDeviation, voidDeviation } from '@/app/(back)/food-safety/actions'
import ActionButton from '@/components/food-safety/ActionButton'
import FoodForm from '@/components/food-safety/FoodForm'
import { ActivityList, Empty, Facts, FoodHeader, Pill, RecordLink, Section, fmtTime } from '@/components/food-safety/ui'
import { covers, foodPage, listActivity, loadDeviation } from '@/lib/forgeFoodSafety'
import { DISPOSITIONS, deviationStatusLabel, dispositionLabel, lotStatusLabel } from '@/lib/forgeFoodSafetyRules'

export const metadata: Metadata = { title: 'Food safety deviation' }

/** Slice 16: one deviation, its affected lots, the 117.150 corrective action and the review that closes it. */
const DeviationPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const { organizationId, userId, rights, timeZone } = await foodPage()
  const found = await loadDeviation(organizationId, rights, id)

  if (!found) notFound()

  const { deviation, lots, log, capa, names, canManage, canVerify } = found
  const activity = await listActivity(organizationId, 'deviation', deviation.id)

  const finalDispositions = DISPOSITIONS.filter(
    item => !['pending', 'hold'].includes(item.key) && (lots.length ? item.key !== 'not_applicable' : true)
  )

  return (
    <div className='flex flex-col gap-6'>
      <FoodHeader
        title={`Deviation ${deviation.deviation_number}`}
        current='deviations'
        rights={rights}
        actions={
          deviation.status === 'corrected' && canVerify && deviation.corrected_by !== userId ? (
            <ActionButton
              action={closeDeviation.bind(null, deviation.id)}
              label='Review and close'
              confirm='Close this deviation? Held lots take the recorded disposition.'
            />
          ) : null
        }
      />
      <Section title='What happened' name='deviation'>
        <div className='flex items-center gap-2'>
          <Pill status={deviation.status} label={deviationStatusLabel(deviation.status)} />
          <span className='text-sm'>Disposition: {dispositionLabel(deviation.disposition)}</span>
        </div>
        <Facts
          items={[
            [
              'Plan',
              <RecordLink
                key='p'
                href={'/food-safety/plans/' + deviation.plan_id}
              >{`${deviation.forge_food_plans?.plan_number} v${deviation.forge_food_plans?.version}`}</RecordLink>
            ],
            [
              'Control',
              deviation.forge_food_controls
                ? `${deviation.forge_food_controls.code} ${deviation.forge_food_controls.name}`
                : 'None'
            ],
            ['Location', deviation.locations?.name],
            [
              'Found',
              `${fmtTime(deviation.detected_at, timeZone)}${deviation.detected_by ? ' by ' + (names.get(deviation.detected_by) || '—') : ''}`
            ],
            ['Source', log ? 'Monitoring reading outside the critical limit' : 'Recorded by hand'],
            [
              'Corrective Action',
              capa ? (
                <RecordLink
                  key='c'
                  href={'/corrective-actions/' + capa.id}
                >{`${capa.action_number} (${capa.status.replace(/_/g, ' ')})`}</RecordLink>
              ) : (
                'None'
              )
            ],
            ['Description', deviation.description],
            ['Immediate action', deviation.immediate_action]
          ]}
        />
        {deviation.forge_food_controls?.corrective_action_procedure ? (
          <div className='bg-warning/5 rounded-md border p-3 text-sm'>
            <p className='font-semibold'>{deviation.forge_food_controls.code} corrective action procedure</p>
            <p className='whitespace-pre-wrap'>{deviation.forge_food_controls.corrective_action_procedure}</p>
          </div>
        ) : null}
      </Section>

      <Section title='Affected lots' name='deviation-lots'>
        {lots.length ? (
          <ul className='flex flex-col gap-1 text-sm'>
            {lots.map((lot: any) => (
              <li key={lot.id} data-deviation-lot={lot.lot_number}>
                <RecordLink href={'/food-safety/lots/' + lot.id}>{lot.lot_number}</RecordLink>{' '}
                <Pill status={lot.status} label={lotStatusLabel(lot.status)} />
              </li>
            ))}
          </ul>
        ) : (
          <Empty>
            No lots named. Identify and hold product made since the last good reading if any could be affected.
          </Empty>
        )}
      </Section>

      <Section title='Corrective action (21 CFR 117.150)' name='correction'>
        {deviation.root_cause ? (
          <Facts
            items={[
              ['Root cause', deviation.root_cause],
              ['Correction', deviation.corrective_action],
              ['Preventing recurrence', deviation.prevent_recurrence],
              ['Disposition', dispositionLabel(deviation.disposition)],
              ['Reanalysis needed', deviation.reanalysis_needed ? 'Yes' : 'No'],
              [
                'Recorded',
                deviation.corrected_at
                  ? `${fmtTime(deviation.corrected_at, timeZone)} by ${names.get(deviation.corrected_by) || '—'}`
                  : '—'
              ],
              [
                'Closed',
                deviation.closed_at
                  ? `${fmtTime(deviation.closed_at, timeZone)} by ${names.get(deviation.closed_by) || '—'}`
                  : '—'
              ]
            ]}
          />
        ) : null}
        {deviation.status === 'voided' ? <p className='text-sm'>Voided: {deviation.void_reason}</p> : null}
        {deviation.status === 'open' && canManage ? (
          <FoodForm
            name='correct'
            action={correctDeviation.bind(null, deviation.id)}
            submitLabel='Record corrective action'
            initial={{
              rootCause: deviation.root_cause || '',
              correctiveAction: deviation.corrective_action || '',
              preventRecurrence: deviation.prevent_recurrence || ''
            }}
            fields={[
              { name: 'rootCause', label: 'Root cause', type: 'textarea', required: true },
              { name: 'correctiveAction', label: 'What was done to correct it', type: 'textarea', required: true },
              {
                name: 'preventRecurrence',
                label: 'What was done to prevent it happening again',
                type: 'textarea',
                required: true
              },
              {
                name: 'disposition',
                label: 'Disposition of affected food',
                type: 'select',
                required: true,
                emptyLabel: 'Pick',
                options: finalDispositions
              },
              { name: 'reanalysisNeeded', label: 'The food safety plan needs reanalysis', type: 'checkbox' }
            ]}
          />
        ) : null}
        {deviation.status === 'corrected' && canVerify && deviation.corrected_by === userId ? (
          <p className='text-textSecondary text-sm'>Someone else with verify permission must review and close it.</p>
        ) : null}
        {deviation.status === 'corrected' && canVerify && deviation.corrected_by !== userId ? (
          <details>
            <summary className='text-primary cursor-pointer text-sm'>Send back for more work</summary>
            <FoodForm
              name='reopen'
              action={reopenDeviation.bind(null, deviation.id)}
              submitLabel='Send back'
              columns={1}
              fields={[{ name: 'reason', label: 'What is missing', type: 'textarea', required: true }]}
            />
          </details>
        ) : null}
        {deviation.status === 'open' && covers(rights.approve, deviation.location_id) ? (
          <details>
            <summary className='text-textSecondary cursor-pointer text-sm'>Void (recorded in error)</summary>
            <FoodForm
              name='void'
              action={voidDeviation.bind(null, deviation.id)}
              submitLabel='Void deviation'
              destructive
              columns={1}
              confirm='Void this deviation? It stays in the history.'
              fields={[{ name: 'reason', label: 'Reason', type: 'textarea', required: true }]}
            />
          </details>
        ) : null}
      </Section>

      <Section title='Activity' name='activity'>
        <ActivityList items={activity} timeZone={timeZone} />
      </Section>
    </div>
  )
}

export default DeviationPage
