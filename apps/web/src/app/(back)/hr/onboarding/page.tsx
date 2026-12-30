import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'

import { Empty, HrHeader, HrTabs, Panel, Pill, Row, Rows, Who } from '@/components/hr/HrBits'
import { HrFormButton } from '@/components/hr/HrForm'
import { offboardFields, onboardFields } from '@/components/hr/hrFields'
import { ProgressLine } from '@/components/hr/HrPieces'
import { everyone, hrPage, type Journey, listChecklists, listJourneys, personOptions } from '@/lib/forgeHr'
import { separationLabel } from '@/lib/forgeHrRules'
import { formatDate } from '@/lib/forgeSupplyRules'

import { startJourney } from '../actions/onboarding'

export const metadata: Metadata = { title: 'Onboarding' }

/** Slice 49: everyone joining or leaving, with how far along they are. */
const OnboardingPage = async () => {
  const session = await hrPage('view', 'manage')

  const [all, checklists] = await Promise.all([
    listJourneys(session.organizationId),
    listChecklists(session.organizationId)
  ])

  const seen = all.filter(
    journey =>
      session.can('view', session.person(journey.personnel_id)) ||
      session.can('manage', session.person(journey.personnel_id))
  )

  const manage = Boolean(session.rights.manage)
  const people = personOptions(session.reachable('manage'))

  const lists = (kind: string) =>
    checklists
      .filter(list => list.kind === kind)
      .sort((a, b) => Number(b.is_default) - Number(a.is_default))
      .map(list => ({ key: list.id, label: list.name }))

  const group = (kind: string) =>
    seen
      .filter(journey => journey.kind === kind && journey.status === 'active')
      .sort((a, b) => a.anchor_on.localeCompare(b.anchor_on))

  const list = (journeys: Journey[], empty: string) =>
    journeys.length ? (
      <Rows>
        {journeys.map(journey => (
          <Row
            key={journey.id}
            end={
              <div className='w-52'>
                <ProgressLine journey={journey} today={session.today} />
              </div>
            }
          >
            <Who
              name={session.name(journey.personnel_id)}
              href={'/hr/onboarding/' + journey.id}
              detail={[
                session.person(journey.personnel_id)?.job,
                `${journey.kind === 'onboarding' ? 'first' : 'last'} day ${formatDate(journey.anchor_on)}`,
                journey.separation_type && separationLabel(journey.separation_type).toLowerCase()
              ]
                .filter(Boolean)
                .join(' · ')}
            />
          </Row>
        ))}
      </Rows>
    ) : (
      <Empty title={empty} />
    )

  const finished = seen.filter(journey => journey.status !== 'active').slice(0, 20)

  return (
    <div className='flex flex-col gap-6'>
      <HrHeader
        eyebrow={session.organizationName}
        title='Onboarding and offboarding'
        description='Each person gets a checklist split between HR, their supervisor and themselves. Courses and documents finish on their own.'
      >
        {manage && everyone(session.rights.manage) ? (
          <Button asChild variant='ghostPrimary'>
            <Link href='/hr/settings/checklists'>Checklists</Link>
          </Button>
        ) : null}
        {manage ? (
          <>
            <HrFormButton
              label='Start offboarding'
              title='Start offboarding'
              fields={offboardFields(session.today, lists('offboarding'), people)}
              action={startJourney}
              base={{ kind: 'offboarding' }}
              submit='Start'
            />
            <HrFormButton
              label='Start onboarding'
              variant='default'
              title='Start onboarding'
              description='For someone already in Personnel. People hired through Hiring start on their own.'
              fields={onboardFields(lists('onboarding'), people)}
              action={startJourney}
              base={{ kind: 'onboarding' }}
              submit='Start'
            />
          </>
        ) : null}
      </HrHeader>
      <HrTabs rights={session.rights} active='onboarding' />
      <Panel title='Joining' flush>
        {list(group('onboarding'), 'No one is onboarding')}
      </Panel>
      <Panel title='Leaving' flush>
        {list(group('offboarding'), 'No one is leaving')}
      </Panel>
      {finished.length ? (
        <Panel title='Finished' flush>
          <Rows>
            {finished.map(journey => (
              <Row
                key={journey.id}
                end={
                  <Pill tone={journey.status === 'complete' ? 'green' : 'slate'}>
                    {journey.status === 'complete' ? `Finished ${formatDate(journey.completed_at)}` : 'Canceled'}
                  </Pill>
                }
              >
                <Who
                  name={session.name(journey.personnel_id)}
                  href={'/hr/onboarding/' + journey.id}
                  detail={journey.name}
                />
              </Row>
            ))}
          </Rows>
        </Panel>
      ) : null}
    </div>
  )
}

export default OnboardingPage
