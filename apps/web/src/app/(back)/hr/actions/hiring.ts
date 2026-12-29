'use server'

import { type Applicant, canHire, db, type HrSession, type Interview, loadJob, one, rpc, write } from '@/lib/forgeHr'
import { fail, hrAction, type HrValues } from '@/lib/forgeHrAction'
import {
  CLOSED_STAGES,
  EMPLOYMENT_TYPES,
  JOB_STATUSES,
  money,
  PAY_TYPES,
  RECOMMENDATIONS,
  recommendationLabel,
  SOURCES,
  stageLabel,
  STAGES
} from '@/lib/forgeHrRules'

/** Slice 49: job openings, applicants, interviews, offers and hiring. */

const jobFor = async (session: HrSession, id: string | null) => {
  const job = id ? await loadJob(session.organizationId, id) : null

  return job && canHire(session, job) ? job : fail('That job was not found.')
}

const applicantFor = async (session: HrSession, id: string) => {
  const applicant = await one<Applicant>('forge_hr_applicants', session.organizationId, id)
  const job = await jobFor(session, applicant?.job_id || null)

  return { applicant: applicant!, job }
}

const log = (session: HrSession, applicantId: string, kind: 'note' | 'stage' | 'interview' | 'offer', body: string) =>
  write(
    db()
      .from('forge_hr_applicant_events')
      .insert({
        organization_id: session.organizationId,
        applicant_id: applicantId,
        kind,
        body: body.slice(0, 4000),
        created_by: session.userId
      })
  )

export const saveJob = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const id = form.id('id', 'Job')

    const row = {
      title: form.need(form.text('title', 'Job title', 160), 'Job title'),
      position_id: form.id('position_id', 'Position'),
      department_id: form.id('department_id', 'Department'),
      location_id: form.id('location_id', 'Location'),
      hiring_manager_id: form.id('hiring_manager_id', 'Supervisor'),
      employment_type: form.pick('employment_type', 'Employment type', EMPLOYMENT_TYPES) || 'full_time',
      openings: form.number('openings', 'Openings', { min: 1, max: 500 }) || 1,
      pay_type: form.pick('pay_type', 'Pay', PAY_TYPES) || 'hourly',
      pay_min: form.number('pay_min', 'Pay from'),
      pay_max: form.number('pay_max', 'Pay to'),
      description: form.text('description', 'Description', 10000),
      target_start_on: form.day('target_start_on', 'Needed by')
    }

    if (row.pay_min !== null && row.pay_max !== null && row.pay_max < row.pay_min)
      fail('"Pay to" must be at least "Pay from".')
    if (id) await jobFor(session, id)
    if (!canHire(session, row))
      fail(row.location_id ? "You can't hire at that location." : 'Choose a location you hire for.')

    const saved = await write(
      id
        ? db().from('forge_hr_jobs').update(row).eq('id', id).eq('organization_id', session.organizationId)
        : db()
            .from('forge_hr_jobs')
            .insert({
              ...row,
              organization_id: session.organizationId,
              job_number: await rpc<string>('forge_hr_next_number', { p_org: session.organizationId, p_kind: 'JOB' }),
              opened_on: session.today,
              created_by: session.userId
            })
    )

    await session.audit(id ? 'job.updated' : 'job.opened', 'hr_job', saved.id, { title: row.title })

    return { message: id ? 'Job saved.' : 'Job opened.', ...(id ? {} : { href: '/hr/hiring/' + saved.id }) }
  })

export const setJobStatus = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const job = await jobFor(session, form.id('id', 'Job'))
    const status = form.need(form.pick('status', 'Status', JOB_STATUSES), 'Status')

    await write(
      db()
        .from('forge_hr_jobs')
        .update({ status, closed_on: status === 'filled' || status === 'closed' ? session.today : null })
        .eq('id', job.id)
        .eq('organization_id', session.organizationId)
    )
    await session.audit('job.status', 'hr_job', job.id, { status })

    return { message: 'Status changed.' }
  })

export const saveApplicant = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const id = form.id('id', 'Applicant')
    const job = id ? (await applicantFor(session, id)).job : await jobFor(session, form.id('job_id', 'Job'))

    const row = {
      first_name: form.need(form.text('first_name', 'First name', 80), 'First name'),
      last_name: form.need(form.text('last_name', 'Last name', 80), 'Last name'),
      email: form.text('email', 'Email', 200),
      phone: form.text('phone', 'Phone', 40),
      source: form.pick('source', 'How they found us', SOURCES) || 'other'
    }

    if (row.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(row.email)) fail('That email address is not valid.')
    if (!id && !['open', 'draft', 'on_hold'].includes(job.status)) fail('This job is closed.')

    const saved = await write(
      id
        ? db().from('forge_hr_applicants').update(row).eq('id', id).eq('organization_id', session.organizationId)
        : db()
            .from('forge_hr_applicants')
            .insert({ ...row, organization_id: session.organizationId, job_id: job.id, created_by: session.userId })
    )

    if (!id) await session.audit('applicant.added', 'hr_applicant', saved.id, { job_id: job.id })

    return { message: id ? 'Saved.' : 'Applicant added.', ...(id ? {} : { href: '/hr/hiring/applicants/' + saved.id }) }
  })

/** Moves an applicant along, or closes them out with a reason. "Hired" only comes from the Hire step. */
export const moveApplicant = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const { applicant } = await applicantFor(session, form.raw('id'))
    const stage = form.need(form.pick('stage', 'Stage', [...STAGES, ...CLOSED_STAGES]), 'Stage')

    if (applicant.stage === 'hired') fail('This applicant has been hired.')
    if (stage === 'hired') fail('Record an accepted offer, then choose Hire.')
    const reason = form.text('close_reason', 'Reason', 1000)

    if (stage === 'rejected' && !reason) fail('Enter why they were not selected. Keep it about the job.')
    if (stage === applicant.stage) return {}
    await write(
      db()
        .from('forge_hr_applicants')
        .update({
          stage,
          stage_at: new Date().toISOString(),
          close_reason: stage === 'rejected' || stage === 'withdrawn' ? reason : null
        })
        .eq('id', applicant.id)
        .eq('organization_id', session.organizationId)
    )
    await log(
      session,
      applicant.id,
      'stage',
      `${stageLabel(applicant.stage)} → ${stageLabel(stage)}${reason ? `: ${reason}` : ''}`
    )

    return { message: `Moved to ${stageLabel(stage)}.` }
  })

export const rateApplicant = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const { applicant } = await applicantFor(session, form.raw('id'))

    await write(
      db()
        .from('forge_hr_applicants')
        .update({ rating: form.need(form.number('rating', 'Rating', { min: 1, max: 5 }), 'Rating') })
        .eq('id', applicant.id)
        .eq('organization_id', session.organizationId)
    )

    return { message: 'Rated.' }
  })

export const addApplicantNote = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const { applicant } = await applicantFor(session, form.raw('id'))

    await log(session, applicant.id, 'note', form.need(form.text('note', 'Note', 4000), 'Note'))

    return { message: 'Note added.' }
  })

export const scheduleInterview = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const { applicant } = await applicantFor(session, form.raw('applicant_id'))
    const at = new Date(form.raw('scheduled_at_utc'))

    if (Number.isNaN(at.getTime())) fail('Enter the date and time.')
    const interviewer = form.id('interviewer_id', 'Interviewer')

    await write(
      db()
        .from('forge_hr_interviews')
        .insert({
          organization_id: session.organizationId,
          applicant_id: applicant.id,
          scheduled_at: at.toISOString(),
          place: form.text('place', 'Where', 200),
          interviewer_id: interviewer,
          created_by: session.userId
        })
    )
    await log(
      session,
      applicant.id,
      'interview',
      `Interview scheduled${interviewer ? ` with ${session.name(interviewer)}` : ''}`
    )

    if (applicant.stage === 'applied' || applicant.stage === 'screen') {
      await db()
        .from('forge_hr_applicants')
        .update({ stage: 'interview', stage_at: new Date().toISOString() })
        .eq('id', applicant.id)
        .eq('organization_id', session.organizationId)
    }

    return { message: 'Interview scheduled.' }
  })

export const finishInterview = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const interview = await one<Interview>('forge_hr_interviews', session.organizationId, form.raw('id'))
    const { applicant } = await applicantFor(session, interview?.applicant_id || '')

    if (form.yes('canceled')) {
      await write(
        db()
          .from('forge_hr_interviews')
          .update({ status: 'canceled' })
          .eq('id', interview!.id)
          .eq('organization_id', session.organizationId)
          .eq('status', 'scheduled')
      )
      await log(session, applicant.id, 'interview', 'Interview canceled')

      return { message: 'Interview canceled.' }
    }

    const recommendation = form.need(form.pick('recommendation', 'Recommendation', RECOMMENDATIONS), 'Recommendation')

    await write(
      db()
        .from('forge_hr_interviews')
        .update({
          status: 'done',
          recommendation,
          score: form.number('score', 'Score', { min: 1, max: 5 }),
          notes: form.text('notes', 'Notes', 4000)
        })
        .eq('id', interview!.id)
        .eq('organization_id', session.organizationId)
        .eq('status', 'scheduled')
    )
    await log(session, applicant.id, 'interview', `Interview finished: ${recommendationLabel(recommendation)}`)

    return { message: 'Interview recorded.' }
  })

export const saveOffer = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const { applicant } = await applicantFor(session, form.raw('id'))

    if (!['applied', 'screen', 'interview', 'offer'].includes(applicant.stage)) fail('This applicant is closed.')
    const payType = form.need(form.pick('offer_pay_type', 'Pay', PAY_TYPES), 'Pay')
    const rate = form.need(form.number('offer_rate', 'Amount', { min: 0.01, max: 5_000_000 }), 'Amount')
    const start = form.need(form.day('offer_start_on', 'Start date'), 'Start date')

    await write(
      db()
        .from('forge_hr_applicants')
        .update({
          stage: 'offer',
          stage_at: new Date().toISOString(),
          offer_pay_type: payType,
          offer_rate: rate,
          offer_start_on: start,
          offer_status: 'sent'
        })
        .eq('id', applicant.id)
        .eq('organization_id', session.organizationId)
    )
    await log(
      session,
      applicant.id,
      'offer',
      `Offer: ${money(rate, payType === 'hourly')} ${payType === 'hourly' ? 'an hour' : 'a year'}, starting ${start}`
    )
    await session.audit('offer.recorded', 'hr_applicant', applicant.id)

    return { message: 'Offer recorded.' }
  })

export const answerOffer = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const { applicant } = await applicantFor(session, form.raw('id'))
    const accepted = form.raw('answer') === 'accepted'

    if (applicant.stage !== 'offer' || !applicant.offer_rate) fail('Record the offer first.')
    await write(
      db()
        .from('forge_hr_applicants')
        .update({ offer_status: accepted ? 'accepted' : 'declined' })
        .eq('id', applicant.id)
        .eq('organization_id', session.organizationId)
    )
    await log(session, applicant.id, 'offer', accepted ? 'Offer accepted' : 'Offer declined')

    return { message: accepted ? 'Accepted. You can hire them now.' : 'Marked as declined.' }
  })

export const hireApplicant = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const { applicant } = await applicantFor(session, form.raw('id'))

    const personnelId = await rpc<string>('forge_hr_hire', {
      p_org: session.organizationId,
      p_actor: session.userId,
      p_applicant: applicant.id,
      p_employee_number: form.text('employee_number', 'Employee number', 60),
      p_checklist: form.id('checklist_id', 'Onboarding')
    })

    await session.audit('applicant.hired', 'personnel', personnelId, { applicant_id: applicant.id })

    return {
      message: `${applicant.first_name} ${applicant.last_name} is now an employee.`,
      href: session.rights.view ? '/hr/people/' + personnelId : '/hr/hiring/' + applicant.job_id
    }
  })
