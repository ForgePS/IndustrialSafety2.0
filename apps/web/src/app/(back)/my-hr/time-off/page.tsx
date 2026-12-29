import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { HrHeader, Panel } from '@/components/hr/HrBits'
import { LedgerTable, RequestList } from '@/components/hr/HrPieces'
import LeaveRequestForm from '@/components/hr/LeaveRequestForm'
import { hrPage, personBalances } from '@/lib/forgeHr'

export const metadata: Metadata = { title: 'My Time Off' }

/** Slice 49: ask for time off, and see every request and how the balance got to where it is. */
const MyTimeOffPage = async () => {
  const session = await hrPage('self')

  if (!session.me) redirect('/my-hr')

  const { types, ledger, requests, balances } = await personBalances(
    session.organizationId,
    session.me.id,
    session.today
  )

  return (
    <div className='flex flex-col gap-6'>
      <HrHeader back={{ href: '/my-hr', label: 'My HR' }} title='Time off' />
      <div className='grid items-start gap-6 xl:grid-cols-[3fr_2fr]'>
        <Panel title='Ask for time off'>
          <LeaveRequestForm
            today={session.today}
            kinds={types.map(type => ({
              id: type.id,
              name: type.name,
              paid: type.is_paid,
              notice: type.notice_days,
              available: balances.find(balance => balance.type.id === type.id)?.available ?? null
            }))}
          />
        </Panel>
        <Panel title='My requests' flush>
          <RequestList requests={[...requests].reverse()} mine today={session.today} />
        </Panel>
      </div>
      <Panel title='Balance history' flush>
        <LedgerTable entries={ledger} types={types} />
      </Panel>
    </div>
  )
}

export default MyTimeOffPage
