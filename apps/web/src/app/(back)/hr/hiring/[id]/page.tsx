import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { TbPlus } from 'react-icons/tb'

import { Empty, Facts, HrHeader, HrTabs, Panel, Pill, Row, Rows, Who } from '@/components/hr/HrBits'
import HiringBoard from '@/components/hr/HiringBoard'
import { type Field, HrFormButton } from '@/components/hr/HrForm'
import { jobFields } from '@/components/hr/hrFields'
import {
  canHire,
  hrPage,
  isCurrent,
  listApplicants,
  listInterviews,
  loadJob,
  personOptions,
  structureChoices
} from '@/lib/forgeHr'
import {
  daysBetween,
  employmentTypeLabel,
  JOB_STATUSES,
  jobStatusLabel,
  money,
  SOURCES,
  sourceLabel,
  stageLabel
} from '@/lib/forgeHrRules'
import { formatDate } from '@/lib/forgeSupplyRules'

import { saveApplicant, saveJob, setJobStatus } from '../../actions/hiring'

export const metadata: Metadata = { title: 'Job' }

const APPLICANT_FIELDS: Field[] = [
  { name: 'first_name', label: 'First name', required: true, half: true },
  { name: 'last_name', label: 'Last name', required: true, half: true },
  { name: 'phone', label: 'Phone', type: 'tel', half: true },
  { name: 'email', label: 'Email', type: 'email', half: true },
  { name: 'source', label: 'How they found us', type: 'select', options: [...SOURCES], required: true, half: true }
]

/** Slice 49: one job's applicants on a board, with the job's details below. */
const JobPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await hrPage('hiring')
  const { id } = await params
  const job = await loadJob(session.organizationId, id)

  if (!job || !canHire(session, job)) notFound()

  const [applicants, interviews, choices] = await Promise.all([
    listApplicants(session.organizationId, id),
    listInterviews(session.organizationId),
    structureChoices(session.organizationId)
  ])

  const board = applicants.filter(applicant => !['rejected', 'withdrawn'].includes(applicant.stage))
  const closed = applicants.filter(applicant => ['rejected', 'withdrawn'].includes(applicant.stage))
  const hourly = job.pay_type === 'hourly'

  return (
    <div className='flex flex-col gap-6'>
      <HrTabs rights={session.rights} active='hiring' />
      <HrHeader
        back={{ href: '/hr/hiring', label: 'Hiring' }}
        title={job.title}
        description={
          <span className='flex flex-wrap items-center gap-2'>
            {[job.job_number, job.department?.name, job.location?.name].filter(Boolean).join(' · ')}
            <Pill tone={job.status === 'open' ? 'green' : 'slate'}>{jobStatusLabel(job.status)}</Pill>
          </span>
        }
      >
        <HrFormButton
          label='Status'
          title='Job status'
          fields={[
            {
              name: 'status',
              label: 'Status',
              type: 'select',
              required: true,
              options: [...JOB_STATUSES],
              value: job.status
            }
          ]}
          action={setJobStatus}
          base={{ id }}
        />
        <HrFormButton
          label='Edit job'
          title='Edit job'
          fields={jobFields(choices, personOptions(session.people.filter(isCurrent)), job)}
          action={saveJob}
          base={{ id }}
        />
        {['open', 'on_hold', 'draft'].includes(job.status) ? (
          <HrFormButton
            label={
              <>
                <TbPlus /> Add applicant
              </>
            }
            variant='default'
            title='Add an applicant'
            fields={APPLICANT_FIELDS}
            action={saveApplicant}
            base={{ job_id: id }}
            submit='Add applicant'
          />
        ) : null}
      </HrHeader>
      <Panel title='Applicants'>
        {board.length ? (
          <HiringBoard
            applicants={board.map(applicant => {
              const next = interviews.find(item => item.applicant_id === applicant.id && item.status === 'scheduled')

              return {
                id: applicant.id,
                name: `${applicant.first_name} ${applicant.last_name}`,
                source: sourceLabel(applicant.source),
                stage: applicant.stage,
                days: Math.max(0, daysBetween(applicant.stage_at.slice(0, 10), session.today)),
                rating: applicant.rating,
                next:
                  applicant.stage === 'offer' && applicant.offer_status
                    ? { sent: 'Offer sent', accepted: 'Accepted: ready to hire', declined: 'Declined' }[
                        applicant.offer_status
                      ] || null
                    : next
                      ? 'Interview ' +
                        new Date(next.scheduled_at).toLocaleDateString('en-US', {
                          timeZone: session.timeZone,
                          month: 'short',
                          day: 'numeric'
                        })
                      : null
              }
            })}
          />
        ) : (
          <Empty title='No applicants yet'>
            Add the first one, or move the job to Open so your team knows you are looking.
          </Empty>
        )}
      </Panel>
      <div className='grid items-start gap-6 xl:grid-cols-2'>
        <Panel title='About this job'>
          <Facts
            items={[
              ['Openings', String(job.openings)],
              ['Employment type', employmentTypeLabel(job.employment_type)],
              [
                'Pay',
                job.pay_min
                  ? `${money(job.pay_min, hourly)}${job.pay_max ? ` to ${money(job.pay_max, hourly)}` : ''} ${hourly ? 'an hour' : 'a year'}`
                  : null
              ],
              ['Reports to', session.name(job.hiring_manager_id)],
              ['Opened', formatDate(job.opened_on)],
              ['Needed by', formatDate(job.target_start_on)]
            ]}
          />
          {job.description ? <p className='mt-5 whitespace-pre-wrap border-t pt-5 text-sm'>{job.description}</p> : null}
        </Panel>
        <Panel title='Not moving forward' flush>
          {closed.length ? (
            <Rows>
              {closed.map(applicant => (
                <Row key={applicant.id} end={<Pill>{stageLabel(applicant.stage)}</Pill>}>
                  <Who
                    name={`${applicant.first_name} ${applicant.last_name}`}
                    href={'/hr/hiring/applicants/' + applicant.id}
                    detail={applicant.close_reason}
                  />
                </Row>
              ))}
            </Rows>
          ) : (
            <Empty title='No one yet' />
          )}
        </Panel>
      </div>
    </div>
  )
}

export default JobPage
