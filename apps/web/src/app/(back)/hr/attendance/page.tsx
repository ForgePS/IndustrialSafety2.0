import type { Metadata } from 'next'

import {
  Empty,
  HrHeader,
  HrTabs,
  Meter,
  Panel,
  Pill,
  Row,
  Rows,
  Stat,
  StatRow,
  TableBox,
  Who
} from '@/components/hr/HrBits'
import { HrFormButton } from '@/components/hr/HrForm'
import { attendanceFields } from '@/components/hr/hrFields'
import { hrPage, listAttendance, personOptions, pointsByPerson } from '@/lib/forgeHr'
import { addDays, attendanceLabel, attendanceStep, hours } from '@/lib/forgeHrRules'
import { formatDate } from '@/lib/forgeSupplyRules'

import { recordAttendance } from '../actions/timeOff'

export const metadata: Metadata = { title: 'Attendance' }

/** Slice 49: attendance points across the people the viewer reaches, highest first, and recent entries. */
const AttendancePage = async () => {
  const session = await hrPage('timeOff')
  const { today, settings } = session
  const people = session.reachable('timeOff')
  const ids = new Set(people.map(person => person.id))

  const rows = (await listAttendance(session.organizationId, { countingOn: today })).filter(row =>
    ids.has(row.personnel_id)
  )

  const month = rows.filter(row => row.event_on > addDays(today, -30))

  const standing = [...pointsByPerson(rows, today)]
    .map(([id, points]) => ({ person: session.person(id)!, points, ...attendanceStep(points, settings) }))
    .filter(row => row.points > 0)
    .sort((a, b) => b.points - a.points)

  return (
    <div className='flex flex-col gap-6'>
      <HrHeader
        eyebrow={session.organizationName}
        title='Attendance'
        description={`Points count for ${settings.attendance_months} months. Protected leave never earns any.`}
      >
        <HrFormButton
          label='Record attendance'
          variant='default'
          title='Record attendance'
          fields={attendanceFields(today, personOptions(people.filter(person => person.id !== session.me?.id)))}
          action={recordAttendance}
          submit='Record'
        />
      </HrHeader>
      <HrTabs rights={session.rights} active='attendance' />
      <StatRow>
        <Stat
          label='At a step'
          value={standing.filter(row => row.reached).length}
          tone={standing.some(row => row.reached) ? 'red' : 'green'}
          detail='Talk with them and decide what to do'
        />
        <Stat label='Absences in 30 days' value={month.filter(row => row.kind === 'absent').length} />
        <Stat
          label='No call, no show in 30 days'
          value={month.filter(row => row.kind === 'no_show').length}
          tone={month.some(row => row.kind === 'no_show') ? 'amber' : 'slate'}
        />
        <Stat
          label='Late or left early in 30 days'
          value={month.filter(row => row.kind === 'late' || row.kind === 'left_early').length}
        />
      </StatRow>
      <Panel title='Standing' flush>
        {standing.length ? (
          <TableBox>
            <thead>
              <tr>
                <th>Employee</th>
                <th>Points</th>
                <th>Step</th>
                <th>Next</th>
              </tr>
            </thead>
            <tbody>
              {standing.map(row => (
                <tr key={row.person.id}>
                  <td>
                    <Who
                      name={row.person.name}
                      href={`/hr/people/${row.person.id}?tab=attendance`}
                      detail={[row.person.job, session.name(row.person.supervisor_id)].filter(Boolean).join(' · ')}
                    />
                  </td>
                  <td className='min-w-40'>
                    <span className='font-semibold tabular-nums'>{hours(row.points)}</span>
                    <Meter
                      percent={(row.points / (row.next?.at || row.reached?.at || row.points)) * 100}
                      tone={row.reached ? 'red' : 'amber'}
                      label={`Points for ${row.person.name}`}
                    />
                  </td>
                  <td>
                    {row.reached ? (
                      <Pill tone='red'>{row.reached.label}</Pill>
                    ) : (
                      <span className='text-textSecondary'>None</span>
                    )}
                  </td>
                  <td className='text-textSecondary whitespace-nowrap'>
                    {row.next ? `${hours(row.next.at - row.points)} to ${row.next.label.toLowerCase()}` : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </TableBox>
        ) : (
          <Empty title='No one has points' />
        )}
      </Panel>
      <Panel title='Last 30 days' flush>
        {month.length ? (
          <Rows>
            {month.map(row => (
              <Row
                key={row.id}
                end={
                  Number(row.points) ? (
                    <Pill tone='amber'>{hours(row.points)}</Pill>
                  ) : (
                    <Pill tone='green'>{row.protected_leave ? 'Protected' : 'Excused'}</Pill>
                  )
                }
              >
                <Who
                  name={session.name(row.personnel_id)}
                  href={`/hr/people/${row.personnel_id}?tab=attendance`}
                  detail={`${attendanceLabel(row.kind)} · ${formatDate(row.event_on)}${row.note ? ` · ${row.note}` : ''}`}
                />
              </Row>
            ))}
          </Rows>
        ) : (
          <Empty title='Nothing recorded in the last 30 days' />
        )}
      </Panel>
    </div>
  )
}

export default AttendancePage
