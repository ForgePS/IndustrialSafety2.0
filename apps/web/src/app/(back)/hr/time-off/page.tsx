import type { Metadata } from 'next'
import Link from 'next/link'

import { Empty, HrHeader, HrTabs, Panel, Rows, SubTabs } from '@/components/hr/HrBits'
import { HrFormButton } from '@/components/hr/HrForm'
import { enterLeaveFields } from '@/components/hr/hrFields'
import { OutGrid, overlapping, RequestList, RequestToDecide } from '@/components/hr/HrPieces'
import { timeOffTabs } from '@/components/hr/timeOffTabs'
import { hrPage, listAbsences, listHolidays, listLeave, listLeaveTypes, personOptions } from '@/lib/forgeHr'
import { addDays, daySpan, isDay } from '@/lib/forgeHrRules'

import { enterLeave } from '../actions/timeOff'

export const metadata: Metadata = { title: 'Time Off' }

/** Slice 49: requests to decide, who is out, and what has been decided. */
const TimeOffPage = async ({ searchParams }: { searchParams: Promise<{ from?: string }> }) => {
  const session = await hrPage('timeOff')
  const { organizationId, today } = session
  const params = await searchParams
  const from = params.from && isDay(params.from) ? params.from : today
  const to = addDays(from, 27)
  const people = session.reachable('timeOff')
  const ids = new Set(people.map(person => person.id))

  const [types, pending, around, absences, holidays] = await Promise.all([
    listLeaveTypes(organizationId),
    listLeave(organizationId, { status: ['pending'] }),
    listLeave(organizationId, { from: from < today ? from : today }),
    listAbsences(organizationId),
    listHolidays(organizationId, from, to)
  ])

  const waiting = pending.filter(request => ids.has(request.personnel_id) && request.personnel_id !== session.me?.id)
  const approved = around.filter(request => request.status === 'approved')
  const decided = around.filter(request => ids.has(request.personnel_id) && request.status !== 'pending').slice(0, 60)

  return (
    <div className='flex flex-col gap-6'>
      <HrHeader
        eyebrow={session.organizationName}
        title='Time off'
        description='Supervisors get requests first. You can decide any of them here.'
      >
        <HrFormButton
          label='Enter time off'
          variant='default'
          title='Enter time off'
          description='Approved as soon as you save it.'
          fields={enterLeaveFields(types, personOptions(people.filter(person => person.id !== session.me?.id)), true)}
          action={enterLeave}
        />
      </HrHeader>
      <HrTabs rights={session.rights} active='time-off' />
      <SubTabs label='Time off' tabs={timeOffTabs(waiting.length)} active='requests' />
      <Panel title='To decide' flush>
        {waiting.length ? (
          <Rows>
            {waiting.map(request => (
              <RequestToDecide
                key={request.id}
                request={request}
                person={session.person(request.personnel_id)}
                conflicts={overlapping(session, request, approved)}
                href={`/hr/people/${request.personnel_id}?tab=time-off`}
              />
            ))}
          </Rows>
        ) : (
          <Empty title='Nothing waiting' />
        )}
      </Panel>
      <Panel
        title='Who is out'
        description={daySpan(from, to)}
        flush
        action={
          <div className='flex gap-1 text-sm font-medium'>
            <Link
              href={'/hr/time-off?from=' + addDays(from, -28)}
              className='text-primary hover:bg-primary/10 rounded-md px-2 py-1'
            >
              ← Earlier
            </Link>
            <Link href='/hr/time-off' className='text-primary hover:bg-primary/10 rounded-md px-2 py-1'>
              Today
            </Link>
            <Link
              href={'/hr/time-off?from=' + addDays(from, 28)}
              className='text-primary hover:bg-primary/10 rounded-md px-2 py-1'
            >
              Later →
            </Link>
          </div>
        }
      >
        <OutGrid
          people={people}
          requests={around.filter(request => request.status === 'approved' || request.status === 'pending')}
          away={absences.filter(item => item.status !== 'canceled' && item.schedule === 'continuous')}
          holidays={holidays}
          from={from}
          days={28}
        />
      </Panel>
      <Panel title='Decided' description='From today on.' flush>
        <RequestList requests={decided} byHr today={today} names={session.name} />
      </Panel>
    </div>
  )
}

export default TimeOffPage
