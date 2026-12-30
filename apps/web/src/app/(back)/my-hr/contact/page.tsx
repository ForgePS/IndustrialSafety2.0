import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import ContactHrForm from '@/components/hr/ContactHrForm'
import { Empty, HrHeader, Panel, Pill } from '@/components/hr/HrBits'
import { HrFormButton } from '@/components/hr/HrForm'
import { db, hrPage, isCurrent } from '@/lib/forgeHr'
import { caseKindLabel } from '@/lib/forgeHrRules'
import { formatDate } from '@/lib/forgeSupplyRules'

import { replyToHr } from '../../hr/actions/cases'

export const metadata: Metadata = { title: 'Contact HR' }

/** Slice 49: write to HR by name or anonymously, and read HR's answers. Only shared notes are ever loaded here. */
const ContactHrPage = async () => {
  const session = await hrPage('self')

  if (!session.me) redirect('/my-hr')

  const { data } = await db()
    .from('forge_hr_cases')
    .select(
      'id, case_number, kind, title, detail, status, created_at, notes:forge_hr_case_notes(id, body, shared, created_by, created_at)'
    )
    .eq('organization_id', session.organizationId)
    .eq('reported_by_id', session.me.id)
    .eq('source', 'employee')
    .eq('notes.shared', true)
    .order('created_at', { ascending: false })
    .limit(50)

  const mine = (data || []) as any[]

  return (
    <div className='flex flex-col gap-6'>
      <HrHeader
        back={{ href: '/my-hr', label: 'My HR' }}
        title='Contact HR'
        description='Ask a question, raise a concern or ask for an accommodation. If someone is in danger, call 911 first.'
      />
      <div className='grid items-start gap-6 xl:grid-cols-[3fr_2fr]'>
        <Panel title='New message'>
          <ContactHrForm
            people={session.people
              .filter(person => isCurrent(person) && person.id !== session.me!.id)

              // No employee numbers here: people sign in to kiosks with them.
              .map(person => ({ key: person.id, label: [person.name, person.job].filter(Boolean).join(', ') }))}
          />
        </Panel>
        <Panel title='My messages' flush>
          {mine.length ? (
            <ul className='divide-y'>
              {mine.map(item => (
                <li key={item.id} className='flex flex-col gap-3 px-5 py-4 text-sm'>
                  <div className='flex flex-wrap items-center justify-between gap-2'>
                    <div>
                      <p className='font-medium'>{item.title}</p>
                      <p className='text-textSecondary text-xs'>
                        {item.case_number} · {caseKindLabel(item.kind)} · {formatDate(item.created_at)}
                      </p>
                    </div>
                    <Pill tone={item.status === 'closed' ? 'slate' : item.status === 'open' ? 'violet' : 'blue'}>
                      {item.status === 'closed' ? 'Closed' : item.status === 'open' ? 'Sent' : 'HR is working on it'}
                    </Pill>
                  </div>
                  <p className='text-textSecondary whitespace-pre-wrap'>{item.detail}</p>
                  {[...item.notes]
                    .sort((a, b) => a.created_at.localeCompare(b.created_at))
                    .map((note: any) => (
                      <div
                        key={note.id}
                        className={
                          'rounded-lg px-4 py-2.5 ' +
                          (note.created_by === session.userId ? 'bg-muted/60 ml-6' : 'bg-primary/10 mr-6')
                        }
                      >
                        <p className='text-textSecondary text-xs'>
                          {note.created_by === session.userId ? 'You' : 'HR'} · {formatDate(note.created_at)}
                        </p>
                        <p className='whitespace-pre-wrap'>{note.body}</p>
                      </div>
                    ))}
                  {item.status !== 'closed' ? (
                    <div>
                      <HrFormButton
                        label='Add a message'
                        size='sm'
                        title={item.title}
                        fields={[{ name: 'body', label: 'Message', type: 'textarea', rows: 5, required: true }]}
                        action={replyToHr}
                        base={{ id: item.id }}
                        submit='Send'
                      />
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <Empty title='No messages yet' />
          )}
        </Panel>
      </div>
    </div>
  )
}

export default ContactHrPage
