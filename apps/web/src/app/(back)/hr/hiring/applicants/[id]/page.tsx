import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { Empty, Face, Facts, HrHeader, HrTabs, Panel, Pill, Row, Rows } from '@/components/hr/HrBits'
import { HrActionButton, HrFormButton } from '@/components/hr/HrForm'
import { FileList } from '@/components/hr/HrPieces'
import HrUpload from '@/components/hr/HrUpload'
import {
  type Applicant,
  canHire,
  db,
  hrPage,
  isCurrent,
  listChecklists,
  listFiles,
  listInterviews,
  loadJob,
  one,
  personOptions,
  userNames
} from '@/lib/forgeHr'
import {
  FILE_CATEGORIES,
  payText,
  PAY_TYPES,
  RECOMMENDATIONS,
  recommendationLabel,
  SOURCES,
  sourceLabel,
  stageLabel
} from '@/lib/forgeHrRules'
import { formatDate } from '@/lib/forgeSupplyRules'

import {
  addApplicantNote,
  answerOffer,
  finishInterview,
  hireApplicant,
  moveApplicant,
  rateApplicant,
  saveApplicant,
  saveOffer,
  scheduleInterview
} from '../../../actions/hiring'

export const metadata: Metadata = { title: 'Applicant' }

const FIVE = [1, 2, 3, 4, 5].map(value => ({ key: String(value), label: '★'.repeat(value) }))

/** Slice 49: one applicant: interviews, notes, offer, and hiring them. */
const ApplicantPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await hrPage('hiring')
  const { id } = await params
  const { organizationId, timeZone } = session
  const applicant = await one<Applicant>('forge_hr_applicants', organizationId, id)
  const job = applicant && (await loadJob(organizationId, applicant.job_id))

  if (!applicant || !job || !canHire(session, job)) notFound()

  const [interviews, files, checklists, events] = await Promise.all([
    listInterviews(organizationId, id),
    listFiles(organizationId, { applicantId: id }),
    listChecklists(organizationId),
    db()
      .from('forge_hr_applicant_events')
      .select('id, kind, body, created_by, created_at')
      .eq('organization_id', organizationId)
      .eq('applicant_id', id)
      .order('created_at', { ascending: false })
      .limit(200)
  ])

  const history = (events.data || []) as any[]
  const names = await userNames(history.map(item => item.created_by))
  const name = `${applicant.first_name} ${applicant.last_name}`
  const live = ['applied', 'screen', 'interview', 'offer'].includes(applicant.stage)

  const when = (value: string) =>
    new Date(value).toLocaleString('en-US', {
      timeZone,
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    })

  return (
    <div className='flex flex-col gap-6'>
      <HrTabs rights={session.rights} active='hiring' />
      <div className='flex flex-wrap items-center gap-5'>
        <Face name={name} large />
        <div className='min-w-0 flex-1'>
          <HrHeader
            back={{ href: '/hr/hiring/' + job.id, label: job.title }}
            title={name}
            description={
              <span className='flex flex-wrap items-center gap-2'>
                <Pill tone={applicant.stage === 'hired' ? 'green' : live ? 'violet' : 'slate'}>
                  {stageLabel(applicant.stage)}
                </Pill>
                {applicant.rating ? (
                  <span aria-label={`Rated ${applicant.rating} of 5`}>{'★'.repeat(applicant.rating)}</span>
                ) : null}
                {applicant.close_reason}
              </span>
            }
          >
            {live ? (
              <>
                <HrFormButton
                  label='Not moving forward'
                  variant='ghostDestructive'
                  title={`Close out ${name}`}
                  description='Keep the reason about the job: skills, experience, schedule.'
                  fields={[
                    {
                      name: 'stage',
                      label: 'What happened',
                      type: 'select',
                      required: true,
                      options: [
                        { key: 'rejected', label: 'We chose not to continue' },
                        { key: 'withdrawn', label: 'They withdrew' }
                      ]
                    },
                    { name: 'close_reason', label: 'Reason', type: 'textarea', rows: 3 }
                  ]}
                  action={moveApplicant}
                  base={{ id }}
                  submit='Close out'
                  danger
                />
                <HrFormButton
                  label={applicant.offer_rate ? 'Change offer' : 'Make offer'}
                  title={`Offer for ${name}`}
                  fields={[
                    {
                      name: 'offer_pay_type',
                      label: 'Pay',
                      type: 'select',
                      required: true,
                      half: true,
                      options: [...PAY_TYPES],
                      value: applicant.offer_pay_type || job.pay_type
                    },
                    {
                      name: 'offer_rate',
                      label: 'Amount',
                      type: 'number',
                      step: '0.01',
                      required: true,
                      half: true,
                      value: applicant.offer_rate || job.pay_min
                    },
                    {
                      name: 'offer_start_on',
                      label: 'Start date',
                      type: 'date',
                      required: true,
                      half: true,
                      value: applicant.offer_start_on || job.target_start_on
                    }
                  ]}
                  action={saveOffer}
                  base={{ id }}
                  submit='Record offer'
                />
              </>
            ) : null}
            {applicant.stage === 'offer' && applicant.offer_status === 'accepted' ? (
              <HrFormButton
                label='Hire'
                variant='default'
                title={`Hire ${name}`}
                description='This makes their personnel file, sets their starting pay from the offer and starts onboarding.'
                fields={[
                  { name: 'employee_number', label: 'Employee number', half: true },
                  {
                    name: 'checklist_id',
                    label: 'Onboarding checklist',
                    type: 'select',
                    half: true,
                    placeholder: 'None',
                    options: checklists
                      .filter(list => list.kind === 'onboarding')
                      .map(list => ({ key: list.id, label: list.name })),
                    value: checklists.find(list => list.kind === 'onboarding' && list.is_default)?.id
                  }
                ]}
                action={hireApplicant}
                base={{ id }}
                submit='Hire'
              />
            ) : null}
          </HrHeader>
        </div>
      </div>

      {applicant.offer_rate ? (
        <Panel
          title='Offer'
          action={
            applicant.stage === 'offer' ? (
              <>
                {applicant.offer_status !== 'declined' ? (
                  <HrActionButton
                    label='They declined'
                    size='sm'
                    variant='ghost'
                    action={answerOffer}
                    values={{ id, answer: 'declined' }}
                  />
                ) : null}
                {applicant.offer_status !== 'accepted' ? (
                  <HrActionButton
                    label='They accepted'
                    size='sm'
                    variant='tonal'
                    action={answerOffer}
                    values={{ id, answer: 'accepted' }}
                  />
                ) : null}
              </>
            ) : applicant.personnel_id && session.rights.view ? (
              <Link
                href={'/hr/people/' + applicant.personnel_id}
                className='text-primary text-sm font-medium hover:underline'
              >
                Open their HR file
              </Link>
            ) : null
          }
        >
          <Facts
            items={[
              ['Pay', payText(applicant.offer_pay_type, applicant.offer_rate)],
              ['Start date', formatDate(applicant.offer_start_on)],
              [
                'Answer',
                { sent: 'Waiting', accepted: 'Accepted', declined: 'Declined' }[applicant.offer_status || ''] || null
              ]
            ]}
          />
        </Panel>
      ) : null}

      <div className='grid items-start gap-6 xl:grid-cols-[2fr_1fr]'>
        <div className='flex flex-col gap-6'>
          <Panel
            title='Interviews'
            flush
            action={
              live ? (
                <HrFormButton
                  label='Schedule'
                  size='sm'
                  title='Schedule an interview'
                  fields={[
                    { name: 'scheduled_at', label: 'Date and time', type: 'datetime', required: true, half: true },
                    {
                      name: 'interviewer_id',
                      label: 'Interviewer',
                      type: 'select',
                      half: true,
                      options: personOptions(session.people.filter(isCurrent)),
                      value: job.hiring_manager_id
                    },
                    { name: 'place', label: 'Where', placeholder: 'e.g. Front office, phone, video link' }
                  ]}
                  action={scheduleInterview}
                  base={{ applicant_id: id }}
                  submit='Schedule'
                />
              ) : null
            }
          >
            {interviews.length ? (
              <Rows>
                {interviews.map(item => (
                  <Row
                    key={item.id}
                    end={
                      item.status === 'scheduled' ? (
                        <>
                          <HrActionButton
                            label='Cancel'
                            size='sm'
                            variant='ghost'
                            action={finishInterview}
                            values={{ id: item.id, canceled: '1' }}
                            ask='Cancel this interview?'
                          />
                          <HrFormButton
                            label='Record result'
                            size='sm'
                            variant='tonal'
                            title='Interview result'
                            description='Write about the job and the answers given. Leave out age, family, health, religion and the like.'
                            fields={[
                              {
                                name: 'recommendation',
                                label: 'Recommendation',
                                type: 'select',
                                required: true,
                                half: true,
                                options: [...RECOMMENDATIONS]
                              },
                              { name: 'score', label: 'Score', type: 'select', half: true, options: FIVE },
                              { name: 'notes', label: 'Notes', type: 'textarea', rows: 6 }
                            ]}
                            action={finishInterview}
                            base={{ id: item.id }}
                          />
                        </>
                      ) : item.status === 'done' ? (
                        <Pill
                          tone={
                            item.recommendation === 'hire' ? 'green' : item.recommendation === 'no' ? 'red' : 'amber'
                          }
                        >
                          {recommendationLabel(item.recommendation)}
                        </Pill>
                      ) : (
                        <Pill>Canceled</Pill>
                      )
                    }
                  >
                    <p className='font-medium'>{when(item.scheduled_at)}</p>
                    <p className='text-textSecondary'>
                      {[session.name(item.interviewer_id), item.place, item.score && '★'.repeat(item.score)]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                    {item.notes ? <p className='mt-1 whitespace-pre-wrap'>{item.notes}</p> : null}
                  </Row>
                ))}
              </Rows>
            ) : (
              <Empty title='No interviews yet' />
            )}
          </Panel>
          <Panel
            title='Notes and history'
            flush
            action={
              <HrFormButton
                label='Add note'
                size='sm'
                title='Add a note'
                fields={[{ name: 'note', label: 'Note', type: 'textarea', required: true }]}
                action={addApplicantNote}
                base={{ id }}
                submit='Add note'
              />
            }
          >
            {history.length ? (
              <Rows>
                {history.map(item => (
                  <Row key={item.id}>
                    <p className={'whitespace-pre-wrap ' + (item.kind === 'note' ? '' : 'text-textSecondary')}>
                      {item.body}
                    </p>
                    <p className='text-textSecondary text-xs'>
                      {names.get(item.created_by) || 'Someone'} · {when(item.created_at)}
                    </p>
                  </Row>
                ))}
              </Rows>
            ) : (
              <Empty title='Nothing yet' />
            )}
          </Panel>
        </div>
        <div className='flex flex-col gap-6'>
          <Panel
            title='Contact'
            action={
              <>
                <HrFormButton
                  label='Rate'
                  size='sm'
                  variant='ghostPrimary'
                  title={`Rate ${name}`}
                  fields={[
                    {
                      name: 'rating',
                      label: 'Rating',
                      type: 'select',
                      required: true,
                      options: FIVE,
                      value: applicant.rating
                    }
                  ]}
                  action={rateApplicant}
                  base={{ id }}
                />
                <HrFormButton
                  label='Edit'
                  size='sm'
                  variant='ghostPrimary'
                  title='Edit applicant'
                  fields={[
                    {
                      name: 'first_name',
                      label: 'First name',
                      required: true,
                      half: true,
                      value: applicant.first_name
                    },
                    { name: 'last_name', label: 'Last name', required: true, half: true, value: applicant.last_name },
                    { name: 'phone', label: 'Phone', type: 'tel', half: true, value: applicant.phone },
                    { name: 'email', label: 'Email', type: 'email', half: true, value: applicant.email },
                    {
                      name: 'source',
                      label: 'How they found us',
                      type: 'select',
                      options: [...SOURCES],
                      half: true,
                      value: applicant.source
                    }
                  ]}
                  action={saveApplicant}
                  base={{ id }}
                />
              </>
            }
          >
            <Facts
              items={[
                ['Phone', applicant.phone],
                ['Email', applicant.email],
                ['How they found us', sourceLabel(applicant.source)],
                ['Applied', formatDate(applicant.created_at)]
              ]}
            />
          </Panel>
          <Panel
            title='Files'
            flush
            action={
              <HrUpload
                owner={{ applicant_id: id }}
                categories={FILE_CATEGORIES.filter(item =>
                  ['resume', 'offer', 'certification', 'license', 'other'].includes(item.key)
                )}
                size='sm'
              />
            }
          >
            <FileList files={files} today={session.today} canArchive />
          </Panel>
        </div>
      </div>
    </div>
  )
}

export default ApplicantPage
