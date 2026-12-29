import type { Metadata } from 'next'

import { Empty, HrHeader, HrTabs, Panel, Pill, Row, Rows, SubTabs, Who } from '@/components/hr/HrBits'
import { HrFormButton } from '@/components/hr/HrForm'
import { absenceFields } from '@/components/hr/hrFields'
import { timeOffTabs } from '@/components/hr/timeOffTabs'
import { type Absence, hrPage, listAbsences, personOptions } from '@/lib/forgeHr'
import { ABSENCE_SCHEDULES, absenceLabel } from '@/lib/forgeHrRules'
import { formatDate } from '@/lib/forgeSupplyRules'

import { endAbsence, saveAbsence } from '../../actions/timeOff'

export const metadata: Metadata = { title: 'Leaves of Absence' }

/** Slice 49: longer leaves (FMLA, medical, military…) with certification and return dates. */
const LeavesPage = async () => {
  const session = await hrPage('timeOff')
  const { today } = session

  const all = (await listAbsences(session.organizationId)).filter(item =>
    session.can('timeOff', session.person(item.personnel_id))
  )

  const open = all.filter(item => item.status === 'open')
  const ended = all.filter(item => item.status !== 'open').slice(0, 30)

  const line = (item: Absence) =>
    [
      absenceLabel(item.reason),
      ABSENCE_SCHEDULES.find(schedule => schedule.key === item.schedule)?.label.toLowerCase(),
      `from ${formatDate(item.start_on)}`,
      item.returned_on
        ? `back ${formatDate(item.returned_on)}`
        : item.expected_return_on && `expected back ${formatDate(item.expected_return_on)}`
    ]
      .filter(Boolean)
      .join(' · ')

  return (
    <div className='flex flex-col gap-6'>
      <HrHeader
        eyebrow={session.organizationName}
        title='Leaves of absence'
        description='FMLA, medical, parental, military and other longer leaves. Supervisors only see that someone is on leave, never why.'
      >
        <HrFormButton
          label='Record a leave'
          variant='default'
          title='Record a leave of absence'
          fields={absenceFields(
            today,
            personOptions(session.reachable('timeOff').filter(person => person.id !== session.me?.id))
          )}
          action={saveAbsence}
        />
      </HrHeader>
      <HrTabs rights={session.rights} active='time-off' />
      <SubTabs label='Time off' tabs={timeOffTabs()} active='leaves' />
      <Panel title='Open' flush>
        {open.length ? (
          <Rows>
            {open.map(item => {
              const late =
                item.certification_due_on && !item.certification_received_on && item.certification_due_on < today

              const self = item.personnel_id === session.me?.id

              return (
                <Row
                  key={item.id}
                  end={
                    <>
                      {item.is_protected ? <Pill tone='green'>Protected</Pill> : null}
                      {late ? (
                        <Pill tone='red'>Certification overdue</Pill>
                      ) : item.certification_due_on && !item.certification_received_on ? (
                        <Pill tone='amber'>Certification due {formatDate(item.certification_due_on)}</Pill>
                      ) : null}
                      {item.expected_return_on && item.expected_return_on < today ? (
                        <Pill tone='red'>Past return date</Pill>
                      ) : null}
                      {self ? null : (
                        <>
                          <HrFormButton
                            label='Edit'
                            size='sm'
                            variant='ghostPrimary'
                            title={`Leave for ${session.name(item.personnel_id)}`}
                            fields={absenceFields(today, undefined, item)}
                            action={saveAbsence}
                            base={{ id: item.id }}
                          />
                          <HrFormButton
                            label='Back at work'
                            size='sm'
                            variant='tonal'
                            title={`${session.name(item.personnel_id)} is back`}
                            fields={[
                              {
                                name: 'returned_on',
                                label: 'First day back',
                                type: 'date',
                                required: true,
                                value: today
                              }
                            ]}
                            action={endAbsence}
                            base={{ id: item.id }}
                            submit='End leave'
                          />
                        </>
                      )}
                    </>
                  }
                >
                  <Who
                    name={session.name(item.personnel_id)}
                    href={`/hr/people/${item.personnel_id}?tab=time-off`}
                    detail={line(item)}
                  />
                </Row>
              )
            })}
          </Rows>
        ) : (
          <Empty title='No one is on a leave of absence' />
        )}
      </Panel>
      {ended.length ? (
        <Panel title='Ended' flush>
          <Rows>
            {ended.map(item => (
              <Row key={item.id}>
                <Who name={session.name(item.personnel_id)} detail={line(item)} />
              </Row>
            ))}
          </Rows>
        </Panel>
      ) : null}
    </div>
  )
}

export default LeavesPage
