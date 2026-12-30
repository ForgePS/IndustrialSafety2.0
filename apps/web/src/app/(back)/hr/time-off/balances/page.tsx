import type { Metadata } from 'next'

import { Empty, HrHeader, HrTabs, Panel, SubTabs } from '@/components/hr/HrBits'
import { HrActionButton } from '@/components/hr/HrForm'
import { BalancesGrid } from '@/components/hr/HrGrids'
import { timeOffTabs } from '@/components/hr/timeOffTabs'
import { balancesFrom, everyone, hrPage, listLeave, listLeaveTypes, listLedger } from '@/lib/forgeHr'

import { runAccruals } from '../../actions/timeOff'

export const metadata: Metadata = { title: 'Time Off Balances' }

/** Slice 49: everyone's balance of one kind of time off, with a box each to load starting balances. */
const BalancesPage = async ({ searchParams }: { searchParams: Promise<{ type?: string }> }) => {
  const session = await hrPage('timeOff')
  const { organizationId, today } = session

  const [{ type }, types, ledger, requests] = await Promise.all([
    searchParams,
    listLeaveTypes(organizationId),
    listLedger(organizationId),
    listLeave(organizationId, { status: ['pending'] })
  ])

  const kinds = types.filter(item => item.tracks_balance)
  const chosen = kinds.find(item => item.id === type) || kinds[0]

  const rows = chosen
    ? session.reachable('timeOff').map(person => {
        const [balance] = balancesFrom(
          [chosen],
          ledger.filter(entry => entry.personnel_id === person.id),
          requests.filter(request => request.personnel_id === person.id),
          today
        )

        return {
          id: person.id,
          name: person.name,
          detail: [person.job, person.department].filter(Boolean).join(' · '),
          available: balance!.available,
          booked: balance!.booked + balance!.nextYear,
          waiting: balance!.waiting
        }
      })
    : []

  return (
    <div className='flex flex-col gap-6'>
      <HrHeader
        eyebrow={session.organizationName}
        title='Balances'
        description='Hours each person has left this year. Booked includes next year. Moving to Forge? Type everyone’s current hours in the last column and add them together.'
      >
        {everyone(session.rights.timeOff) ? <HrActionButton label='Add earned time now' action={runAccruals} /> : null}
      </HrHeader>
      <HrTabs rights={session.rights} active='time-off' />
      <SubTabs label='Time off' tabs={timeOffTabs()} active='balances' />
      {chosen ? (
        <BalancesGrid
          key={chosen.id}
          kinds={kinds.map(item => ({ key: item.id, label: item.name }))}
          typeId={chosen.id}
          rows={rows}
        />
      ) : (
        <Panel title='Balances'>
          <Empty title='No kind of time off keeps a balance'>
            Turn on “Keep a balance” under HR settings, Time off.
          </Empty>
        </Panel>
      )}
    </div>
  )
}

export default BalancesPage
