import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { Empty, Facts, HrHeader, HrTabs, Panel, Pill, Row, Rows, Who } from '@/components/hr/HrBits'
import { HrFormButton } from '@/components/hr/HrForm'
import { FileList } from '@/components/hr/HrPieces'
import HrUpload from '@/components/hr/HrUpload'
import { canWorkCase, db, hrPage, listFiles, loadCase, personOptions, userNames } from '@/lib/forgeHr'
import { holdersOf } from '@/lib/forgeHrNotify'
import {
  CASE_KINDS,
  CASE_ROLES,
  caseKindLabel,
  caseRoleLabel,
  caseStatusLabel,
  OUTCOMES,
  outcomeLabel,
  SEVERITIES,
  severityLabel
} from '@/lib/forgeHrRules'
import { formatDate } from '@/lib/forgeSupplyRules'

import { addCaseNote, addCasePerson, closeCase, reopenCase, updateCase } from '../../actions/cases'

export const metadata: Metadata = { title: 'HR Case' }

/** Slice 49: one case: the original report, who is involved, a running record and the decision. */
const CasePage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await hrPage('cases')
  const { id } = await params
  const { organizationId, timeZone } = session
  const item = await loadCase(organizationId, id)

  if (!item || !canWorkCase(session, item)) notFound()

  const [{ data }, files, workers] = await Promise.all([
    db()
      .from('forge_hr_case_notes')
      .select('id, kind, body, shared, created_by, created_at')
      .eq('organization_id', organizationId)
      .eq('case_id', id)
      .order('created_at', { ascending: false })
      .limit(500),
    listFiles(organizationId, { caseId: id }),
    holdersOf(organizationId, 'cases', item)
  ])

  const notes = (data || []) as any[]

  const about = new Set(
    item.people
      .filter(person => person.role === 'about')
      .map(person => session.person(person.personnel_id)?.auth_user_id)
  )

  const names = await userNames([...notes.map(note => note.created_by), ...workers, item.assigned_to])
  const open = item.status !== 'closed'
  const canReply = Boolean(item.reported_by_id) && item.source === 'employee'

  return (
    <div className='flex flex-col gap-6'>
      <HrTabs rights={session.rights} active='cases' />
      <HrHeader
        back={{ href: '/hr/cases', label: 'Cases' }}
        title={item.title}
        description={
          <span className='flex flex-wrap items-center gap-2'>
            {item.case_number} · {caseKindLabel(item.kind)}
            <Pill tone={open ? 'violet' : 'green'}>
              {open ? caseStatusLabel(item.status) : outcomeLabel(item.outcome)}
            </Pill>
          </span>
        }
      >
        {open ? (
          <>
            <HrFormButton
              label='Edit'
              title='Edit case'
              fields={[
                {
                  name: 'kind',
                  label: 'Kind',
                  type: 'select',
                  required: true,
                  half: true,
                  options: [...CASE_KINDS],
                  value: item.kind
                },
                {
                  name: 'severity',
                  label: 'Priority',
                  type: 'select',
                  required: true,
                  half: true,
                  options: [...SEVERITIES],
                  value: item.severity
                },
                {
                  name: 'assigned_to',
                  label: 'Assigned to',
                  type: 'select',
                  half: true,
                  placeholder: 'No one',
                  options: workers
                    .filter(userId => !about.has(userId))
                    .map(userId => ({ key: userId, label: names.get(userId) || 'Someone' })),
                  value: item.assigned_to
                },
                { name: 'due_on', label: 'Due', type: 'date', half: true, value: item.due_on }
              ]}
              action={updateCase}
              base={{ id }}
            />
            <HrFormButton
              label='Close case'
              variant='default'
              title='Close this case'
              fields={[
                { name: 'outcome', label: 'Outcome', type: 'select', required: true, options: [...OUTCOMES] },
                { name: 'resolution', label: 'What was decided and done', type: 'textarea', rows: 6, required: true }
              ]}
              action={closeCase}
              base={{ id }}
              submit='Close case'
            />
          </>
        ) : (
          <HrFormButton
            label='Reopen'
            title='Reopen this case'
            fields={[{ name: 'note', label: 'Reason', required: true }]}
            action={reopenCase}
            base={{ id }}
            submit='Reopen'
          />
        )}
      </HrHeader>
      <div className='grid items-start gap-6 xl:grid-cols-[2fr_1fr]'>
        <div className='flex flex-col gap-6'>
          {!open ? (
            <Panel title='Decision' description={`Closed ${formatDate(item.closed_at)}`}>
              <p className='whitespace-pre-wrap text-sm'>{item.resolution}</p>
            </Panel>
          ) : null}
          <Panel
            title='Original report'
            description={`Received ${formatDate(item.created_at)}${item.source === 'anonymous' ? ', sent without a name' : ''}`}
          >
            <p className='whitespace-pre-wrap text-sm'>{item.detail}</p>
          </Panel>
          <Panel
            title='Record'
            flush
            action={
              open ? (
                <>
                  {canReply ? (
                    <HrFormButton
                      label='Reply to employee'
                      size='sm'
                      title={`Reply to ${session.name(item.reported_by_id)}`}
                      description='They read this under My HR.'
                      fields={[{ name: 'body', label: 'Message', type: 'textarea', rows: 5, required: true }]}
                      action={addCaseNote}
                      base={{ id, shared: '1' }}
                      submit='Send'
                    />
                  ) : null}
                  <HrFormButton
                    label='Add note'
                    size='sm'
                    variant='tonal'
                    title='Add a note'
                    description='Kept as written, with your name and the time. Employees don’t see notes.'
                    fields={[
                      {
                        name: 'kind',
                        label: 'Kind',
                        type: 'select',
                        required: true,
                        value: 'note',
                        options: [
                          { key: 'note', label: 'Note' },
                          { key: 'interview', label: 'Interview' }
                        ]
                      },
                      { name: 'body', label: 'Note', type: 'textarea', rows: 7, required: true }
                    ]}
                    action={addCaseNote}
                    base={{ id }}
                    submit='Add note'
                  />
                </>
              ) : null
            }
          >
            {notes.length ? (
              <Rows>
                {notes.map(note => (
                  <Row
                    key={note.id}
                    end={
                      note.shared ? (
                        <Pill tone='blue'>Employee can see</Pill>
                      ) : note.kind === 'interview' ? (
                        <Pill>Interview</Pill>
                      ) : null
                    }
                  >
                    <p className='whitespace-pre-wrap'>{note.body}</p>
                    <p className='text-textSecondary mt-1 text-xs'>
                      {names.get(note.created_by) || 'Someone'} ·{' '}
                      {new Date(note.created_at).toLocaleString('en-US', {
                        timeZone,
                        dateStyle: 'medium',
                        timeStyle: 'short'
                      })}
                    </p>
                  </Row>
                ))}
              </Rows>
            ) : (
              <Empty title='No notes yet' />
            )}
          </Panel>
        </div>
        <div className='flex flex-col gap-6'>
          <Panel title='Details'>
            <Facts
              items={[
                ['Priority', severityLabel(item.severity)],
                ['Assigned to', item.assigned_to ? names.get(item.assigned_to) : 'No one'],
                ['Due', formatDate(item.due_on)],
                ['Reported by', item.source === 'anonymous' ? 'Anonymous' : session.name(item.reported_by_id)]
              ]}
            />
          </Panel>
          <Panel
            title='People'
            flush
            action={
              open ? (
                <HrFormButton
                  label='Add'
                  size='sm'
                  title='Add someone to this case'
                  fields={[
                    {
                      name: 'personnel_id',
                      label: 'Employee',
                      type: 'select',
                      required: true,
                      options: personOptions(session.people.filter(person => !person.archived_at))
                    },
                    { name: 'role', label: 'Part', type: 'select', required: true, options: [...CASE_ROLES] }
                  ]}
                  action={addCasePerson}
                  base={{ id }}
                  submit='Add'
                />
              ) : null
            }
          >
            {item.people.length ? (
              <Rows>
                {item.people.map(person => (
                  <Row key={person.id}>
                    <Who name={session.name(person.personnel_id)} detail={caseRoleLabel(person.role)} />
                  </Row>
                ))}
              </Rows>
            ) : (
              <Empty title='No one named' />
            )}
          </Panel>
          <Panel
            title='Files'
            flush
            action={open ? <HrUpload owner={{ case_id: id }} categories={[]} category='case' size='sm' /> : null}
          >
            <FileList files={files} today={session.today} canArchive={open} />
          </Panel>
        </div>
      </div>
    </div>
  )
}

export default CasePage
