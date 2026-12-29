import type { Metadata } from 'next'

import {
  Empty,
  HrHeader,
  HrTabs,
  Panel,
  Pill,
  Row,
  Rows,
  Stat,
  StatRow,
  Subject,
  type Tone
} from '@/components/hr/HrBits'
import { HrFormButton } from '@/components/hr/HrForm'
import { type HrCase, hrPage, listCases, personOptions, userNames } from '@/lib/forgeHr'
import {
  CASE_KINDS,
  caseKindLabel,
  caseStatusLabel,
  daysBetween,
  outcomeLabel,
  SEVERITIES,
  severityLabel
} from '@/lib/forgeHrRules'
import { formatDate } from '@/lib/forgeSupplyRules'

import { openCase } from '../actions/cases'

export const metadata: Metadata = { title: 'HR Cases' }

const SEVERITY_TONES: Record<string, Tone> = { low: 'slate', normal: 'blue', high: 'amber', urgent: 'red' }

/** Slice 49: employee relations cases. A case about the viewer is left out, and so is any count of it. */
const CasesPage = async () => {
  const session = await hrPage('cases')
  const cases = await listCases(session)
  const names = await userNames(cases.map(item => item.assigned_to))
  const open = cases.filter(item => item.status !== 'closed')
  const closed = cases.filter(item => item.status === 'closed')
  const days = closed.map(item => daysBetween(item.created_at.slice(0, 10), item.closed_at!.slice(0, 10)))

  const list = (rows: HrCase[]) => (
    <Rows>
      {rows.map(item => (
        <Row
          key={item.id}
          end={
            <>
              {item.status !== 'closed' && item.due_on && item.due_on < session.today ? (
                <Pill tone='red'>Overdue</Pill>
              ) : null}
              {item.status !== 'closed' && item.severity !== 'normal' ? (
                <Pill tone={SEVERITY_TONES[item.severity]}>{severityLabel(item.severity)}</Pill>
              ) : null}
              <Pill tone={item.status === 'open' ? 'violet' : item.status === 'working' ? 'blue' : 'slate'}>
                {item.status === 'closed' ? outcomeLabel(item.outcome) : caseStatusLabel(item.status)}
              </Pill>
            </>
          }
        >
          <Subject
            name={item.title}
            href={'/hr/cases/' + item.id}
            detail={[
              item.case_number,
              caseKindLabel(item.kind),
              item.source === 'anonymous'
                ? 'anonymous'
                : item.reported_by_id && `from ${session.name(item.reported_by_id)}`,
              formatDate(item.created_at),
              item.assigned_to ? names.get(item.assigned_to) : 'no one assigned'
            ]
              .filter(Boolean)
              .join(' · ')}
          />
        </Row>
      ))}
    </Rows>
  )

  return (
    <div className='flex flex-col gap-6'>
      <HrHeader
        eyebrow={session.organizationName}
        title='Cases'
        description='Questions, complaints, investigations and accommodation requests. Only people with case access see them, and never a case about themselves.'
      >
        <HrFormButton
          label='Open a case'
          variant='default'
          title='Open a case'
          fields={[
            { name: 'title', label: 'Title', required: true },
            { name: 'kind', label: 'Kind', type: 'select', required: true, half: true, options: [...CASE_KINDS] },
            {
              name: 'severity',
              label: 'Priority',
              type: 'select',
              required: true,
              half: true,
              options: [...SEVERITIES],
              value: 'normal'
            },
            {
              name: 'reported_by_id',
              label: 'Reported by',
              type: 'select',
              half: true,
              placeholder: 'Not an employee, or not known',
              options: personOptions(session.people.filter(person => !person.archived_at))
            },
            {
              name: 'about_id',
              label: 'Who it is about',
              type: 'select',
              half: true,
              placeholder: 'No one yet',
              options: personOptions(
                session.people.filter(person => !person.archived_at && person.id !== session.me?.id)
              ),
              help: 'If they work in HR, they won’t see this case.'
            },
            { name: 'due_on', label: 'Due', type: 'date', half: true },
            {
              name: 'detail',
              label: 'What happened',
              type: 'textarea',
              rows: 6,
              required: true,
              help: 'Kept as written. Add notes for anything new.'
            }
          ]}
          action={openCase}
          submit='Open case'
        />
      </HrHeader>
      <HrTabs rights={session.rights} active='cases' />
      <StatRow>
        <Stat
          label='New'
          value={open.filter(item => item.status === 'open').length}
          tone={open.some(item => item.status === 'open') ? 'amber' : 'green'}
        />
        <Stat label='In progress' value={open.filter(item => item.status === 'working').length} />
        <Stat
          label='Overdue'
          value={open.filter(item => item.due_on && item.due_on < session.today).length}
          tone={open.some(item => item.due_on && item.due_on < session.today) ? 'red' : 'slate'}
        />
        <Stat
          label='Usual time to close'
          value={
            days.length
              ? `${Math.round(days.reduce((sum, value) => sum + value, 0) / days.length)} days`
              : 'None closed'
          }
        />
      </StatRow>
      <Panel title='Open' flush>
        {open.length ? (
          list(open)
        ) : (
          <Empty title='No open cases'>Employees reach you from My HR, by name or anonymously.</Empty>
        )}
      </Panel>
      {closed.length ? (
        <Panel title='Closed' flush>
          {list(closed.slice(0, 50))}
        </Panel>
      ) : null}
    </div>
  )
}

export default CasesPage
