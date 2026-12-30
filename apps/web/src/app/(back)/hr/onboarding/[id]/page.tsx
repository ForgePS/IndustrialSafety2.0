import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { createServiceRoleClient } from '@repo/supabase/server'

import { Facts, HrHeader, HrTabs, Notice, Panel, Pill, Row, Rows } from '@/components/hr/HrBits'
import { HrActionButton, HrFormButton } from '@/components/hr/HrForm'
import { ProgressLine, StepList } from '@/components/hr/HrPieces'
import { hrPage, listJourneys, one } from '@/lib/forgeHr'
import { separationLabel } from '@/lib/forgeHrRules'
import { formatDate } from '@/lib/forgeSupplyRules'

import { cancelJourney, finishSeparation } from '../../actions/onboarding'

export const metadata: Metadata = { title: 'Onboarding Checklist' }

/** Company property still out to someone who is leaving, from Safety Supplies and Assets. */
const stillOut = async (organizationId: string, personnelId: string) => {
  const db = createServiceRoleClient() as any

  const [{ data: supplies }, { data: assets }] = await Promise.all([
    db
      .from('forge_supply_assignments')
      .select('id, quantity, item:forge_supply_items(name)')
      .eq('organization_id', organizationId)
      .eq('personnel_id', personnelId)
      .eq('status', 'assigned')
      .limit(200),
    db
      .from('forge_assets')
      .select('id, name, asset_number')
      .eq('organization_id', organizationId)
      .eq('custodian_personnel_id', personnelId)
      .is('archived_at', null)
      .limit(200)
  ])

  return [
    ...((supplies || []) as any[]).map(row => ({
      id: row.id,
      name: `${row.item?.name || 'Item'}${Number(row.quantity) > 1 ? ` × ${Number(row.quantity)}` : ''}`,
      from: 'Safety Supplies'
    })),
    ...((assets || []) as any[]).map(row => ({ id: row.id, name: row.name || row.asset_number, from: 'Assets' }))
  ]
}

const JourneyPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await hrPage('view', 'manage')
  const { id } = await params
  const found = await one<{ personnel_id: string }>('forge_hr_journeys', session.organizationId, id, 'personnel_id')
  const person = session.person(found?.personnel_id)

  if (!person || !(session.can('view', person) || session.can('manage', person))) notFound()
  const journey = (await listJourneys(session.organizationId, { personnelId: person.id })).find(item => item.id === id)

  if (!journey) notFound()
  const manage = session.can('manage', person)
  const leaving = journey.kind === 'offboarding'
  const property = leaving && journey.status === 'active' ? await stillOut(session.organizationId, person.id) : []
  const ready = leaving && journey.status === 'active' && journey.steps.every(step => step.status !== 'open')

  return (
    <div className='flex flex-col gap-6'>
      <HrTabs rights={session.rights} active='onboarding' />
      <HrHeader
        back={{ href: '/hr/onboarding', label: 'Onboarding' }}
        title={person.name}
        description={
          <span className='flex flex-wrap items-center gap-2'>
            {journey.name} · {leaving ? 'last day' : 'first day'} {formatDate(journey.anchor_on)}
            {journey.status !== 'active' ? (
              <Pill tone={journey.status === 'complete' ? 'green' : 'slate'}>
                {journey.status === 'complete' ? 'Complete' : 'Canceled'}
              </Pill>
            ) : null}
          </span>
        }
      >
        {manage && journey.status === 'active' ? (
          <>
            <HrFormButton
              label={`Cancel ${journey.kind}`}
              variant='ghostDestructive'
              title={`Cancel this ${journey.kind}`}
              fields={[{ name: 'note', label: 'Reason' }]}
              action={cancelJourney}
              base={{ id }}
              submit={`Cancel ${journey.kind}`}
              danger
            />
            {ready ? (
              <HrActionButton
                label='End employment'
                variant='default'
                action={finishSeparation}
                values={{ id }}
                ask={`End ${person.name}'s employment on ${formatDate(journey.anchor_on)}? Their personnel file changes to Terminated and their benefits end.`}
              />
            ) : null}
          </>
        ) : null}
      </HrHeader>
      {ready ? (
        <Notice tone='green'>Every step is finished. Choose End employment to update the personnel file.</Notice>
      ) : null}
      <div className='grid items-start gap-6 xl:grid-cols-[1fr_20rem]'>
        <Panel title='Steps'>
          <StepList
            journey={journey}
            viewer={manage ? 'hr' : 'employee'}
            today={session.today}
            personnelId={person.id}
          />
        </Panel>
        <div className='flex flex-col gap-6'>
          <Panel title='Progress'>
            <ProgressLine journey={journey} today={session.today} />
          </Panel>
          <Panel title='Details'>
            <Facts
              items={[
                ['Job', person.job],
                ['Supervisor', session.name(person.supervisor_id)],
                ...(leaving
                  ? ([
                      ['Leaving because', separationLabel(journey.separation_type)],
                      [
                        'Would hire again',
                        journey.rehire_eligible === null ? null : journey.rehire_eligible ? 'Yes' : 'No'
                      ],
                      ...(manage ? [['Details', journey.separation_reason] as [string, string | null]] : [])
                    ] as [string, string | null][])
                  : [])
              ]}
            />
          </Panel>
          {leaving && journey.status === 'active' ? (
            <Panel title='Company property still out' flush>
              {property.length ? (
                <Rows>
                  {property.map(item => (
                    <Row key={item.id} end={<span className='text-textSecondary text-xs'>{item.from}</span>}>
                      {item.name}
                    </Row>
                  ))}
                </Rows>
              ) : (
                <p className='text-textSecondary px-5 py-4 text-sm'>Nothing on record.</p>
              )}
            </Panel>
          ) : null}
        </div>
      </div>
    </div>
  )
}

export default JourneyPage
