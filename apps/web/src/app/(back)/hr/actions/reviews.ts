'use server'

import { db, everyone, type Goal, type HrSession, one, type Review, type ReviewTemplate, write } from '@/lib/forgeHr'
import { fail, hrAction, type HrResult, type HrValues, staffOrSupervisor } from '@/lib/forgeHrAction'
import { notifyHr } from '@/lib/forgeHrNotify'
import { cleanAnswers, overallRating, parseQuestions, type ReviewQuestion, unanswered } from '@/lib/forgeHrRules'

/** Slice 49: performance reviews and goals. A review keeps the questions it started with. */

const template = async (session: HrSession, id: string | null) =>
  (id && (await one<ReviewTemplate>('forge_hr_review_templates', session.organizationId, id))) ||
  fail('Choose a review form.')

const tell = (
  session: HrSession,
  review: Pick<Review, 'id' | 'name'>,
  userId: string | null | undefined,
  title: string,
  link: string
) =>
  notifyHr({
    organizationId: session.organizationId,
    event: 'review_ready',
    resource: { type: 'hr_review', id: review.id },
    title,
    body: `${review.name}. Open it in Forge.`,
    link,
    to: [userId],
    actorUserId: session.userId
  })

const announce = async (session: HrSession, review: Review) =>
  review.status === 'self'
    ? tell(
        session,
        review,
        session.person(review.personnel_id)?.auth_user_id,
        'Your self-review is ready to fill in',
        '/my-hr/reviews/' + review.id
      )
    : tell(
        session,
        review,
        session.person(review.reviewer_id)?.auth_user_id,
        `Review to write for ${session.name(review.personnel_id)}`,
        '/my-team/reviews/' + review.id
      )

/** Starts a review for everyone chosen, each with their own supervisor as the reviewer. */
export const startCycle = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    if (!session.rights.performance) fail("You can't start reviews.")
    const chosen = await template(session, form.id('template_id', 'Review form'))
    const location = form.id('location_id', 'Location')
    const department = form.id('department_id', 'Department')
    const type = form.raw('employment_type')

    const row = {
      name: form.need(form.text('name', 'Name', 120), 'Name'),
      period_start: form.need(form.day('period_start', 'Period from'), 'Period from'),
      period_end: form.need(form.day('period_end', 'Period to'), 'Period to'),
      due_on: form.need(form.day('due_on', 'Due'), 'Due')
    }

    if (row.period_end < row.period_start) fail('"Period to" must be after "Period from".')

    const people = session
      .reachable('performance')
      .filter(
        person =>
          (!location || person.location_id === location) &&
          (!department || person.department_id === department) &&
          (!type || person.employment_type === type)
      )

    const ready = people.filter(person => person.supervisor_id && session.person(person.supervisor_id))
    const skipped = people.length - ready.length

    if (!ready.length)
      fail(people.length ? 'None of those people have a supervisor on their personnel file.' : 'No one matches.')

    const cycle = await write(
      db()
        .from('forge_hr_review_cycles')
        .insert({ ...row, organization_id: session.organizationId, created_by: session.userId })
    )

    const { data, error } = await db()
      .from('forge_hr_reviews')
      .insert(
        ready.map(person => ({
          ...row,
          organization_id: session.organizationId,
          cycle_id: cycle.id,
          personnel_id: person.id,
          reviewer_id: person.supervisor_id,
          questions: chosen.questions,

          // Someone without a sign-in can't fill in a self-review, so theirs starts with the supervisor.
          status: chosen.self_review && person.auth_user_id ? 'self' : 'manager',
          created_by: session.userId
        }))
      )
      .select('*')

    if (error) {
      await db()
        .from('forge_hr_review_cycles')
        .delete()
        .eq('id', cycle.id)
        .eq('organization_id', session.organizationId)
      fail('The reviews could not be started. Try again.')
    }

    await session.audit('review_cycle.started', 'hr_review_cycle', cycle.id, { reviews: ready.length, skipped })
    for (const review of (data || []) as Review[]) await announce(session, review)

    return {
      message: `${ready.length} reviews started.${skipped ? ` ${skipped} skipped: no supervisor on file.` : ''}`
    }
  })

export const startReview = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const person = staffOrSupervisor(session, form.id('personnel_id', 'Employee'), 'performance')
    const chosen = await template(session, form.id('template_id', 'Review form'))

    const reviewer = session.can('performance', person)
      ? form.id('reviewer_id', 'Reviewer') || person.supervisor_id
      : session.me!.id

    if (!reviewer) fail('Choose who writes the review.')
    if (reviewer === person.id) fail("People can't review themselves.")

    const review = await write<Review>(
      db()
        .from('forge_hr_reviews')
        .insert({
          organization_id: session.organizationId,
          personnel_id: person.id,
          reviewer_id: reviewer,
          name: chosen.name,
          period_start: form.need(form.day('period_start', 'Period from'), 'Period from'),
          period_end: form.need(form.day('period_end', 'Period to'), 'Period to'),
          due_on: form.need(form.day('due_on', 'Due'), 'Due'),
          questions: chosen.questions,
          status: chosen.self_review && person.auth_user_id ? 'self' : 'manager',
          created_by: session.userId
        })
    )

    await session.audit('review.started', 'hr_review', review.id, { personnel_id: person.id })
    await announce(session, review)

    return { message: 'Review started.' }
  })

const answersFrom = (raw: string) => {
  try {
    return JSON.parse(raw || '{}')
  } catch {
    return fail('Those answers could not be read. Refresh and try again.')
  }
}

/** Saves the self-review while it is open; `submit` sends it to the supervisor. */
export const saveSelfReview = async (values: HrValues) =>
  hrAction(values, async (session, form): Promise<HrResult> => {
    const review = await one<Review>('forge_hr_reviews', session.organizationId, form.raw('id'))

    if (!review || !session.rights.self || review.personnel_id !== session.me?.id || review.status !== 'self')
      fail('This self-review is not open.')
    const questions = review!.questions as ReviewQuestion[]
    const answers = cleanAnswers(questions, answersFrom(form.raw('answers')))
    const submit = form.yes('submit')
    const missing = submit ? unanswered(questions, answers) : []

    if (missing.length) fail(`Answer "${missing[0]!.prompt}" before sending.`)
    await write(
      db()
        .from('forge_hr_reviews')
        .update({
          self_answers: answers,
          ...(submit ? { status: 'manager', self_submitted_at: new Date().toISOString() } : {})
        })
        .eq('id', review!.id)
        .eq('organization_id', session.organizationId)
        .eq('status', 'self')
    )
    if (!submit) return { message: 'Draft saved.' }
    await session.audit('review.self_submitted', 'hr_review', review!.id)
    await tell(
      session,
      review!,
      session.person(review!.reviewer_id)?.auth_user_id,
      `${session.me!.name} finished their self-review`,
      '/my-team/reviews/' + review!.id
    )

    return { message: 'Sent to your supervisor.', href: '/my-hr' }
  })

/** The reviewer (or HR) writes the review; `submit` shares it with the employee to sign. */
export const saveManagerReview = async (values: HrValues) =>
  hrAction(values, async (session, form): Promise<HrResult> => {
    const review = await one<Review>('forge_hr_reviews', session.organizationId, form.raw('id'))
    const person = session.person(review?.personnel_id)

    if (
      !review ||
      !person ||
      person.id === session.me?.id ||
      !(review.reviewer_id === session.me?.id || session.can('performance', person))
    )
      fail('This review was not found.')
    if (review!.status !== 'manager')
      fail(
        review!.status === 'self'
          ? "The employee hasn't finished their self-review yet."
          : 'This review has already been shared.'
      )
    const questions = review!.questions as ReviewQuestion[]
    const answers = cleanAnswers(questions, answersFrom(form.raw('answers')))
    const submit = form.yes('submit')
    const missing = submit ? unanswered(questions, answers) : []

    if (missing.length) fail(`Answer "${missing[0]!.prompt}" before sharing.`)
    await write(
      db()
        .from('forge_hr_reviews')
        .update({
          manager_answers: answers,
          summary: form.text('summary', 'Summary', 6000),
          overall: overallRating(questions, answers),
          ...(submit ? { status: 'shared', manager_submitted_at: new Date().toISOString() } : {})
        })
        .eq('id', review!.id)
        .eq('organization_id', session.organizationId)
        .eq('status', 'manager')
    )
    if (!submit) return { message: 'Draft saved.' }
    await session.audit('review.shared', 'hr_review', review!.id, { personnel_id: person!.id })
    await tell(
      session,
      review!,
      person!.auth_user_id,
      'Your review is ready to read and sign',
      '/my-hr/reviews/' + review!.id
    )

    return { message: `Shared with ${person!.name}.` }
  })

/** Lets the supervisor start when an employee won't or can't do the self-review. */
export const skipSelfReview = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const review = await one<Review>('forge_hr_reviews', session.organizationId, form.raw('id'))
    const person = session.person(review?.personnel_id)

    if (
      !review ||
      !person ||
      person.id === session.me?.id ||
      !(review.reviewer_id === session.me?.id || session.can('performance', person))
    )
      fail('This review was not found.')
    await write(
      db()
        .from('forge_hr_reviews')
        .update({ status: 'manager' })
        .eq('id', review!.id)
        .eq('organization_id', session.organizationId)
        .eq('status', 'self')
    )
    await session.audit('review.self_skipped', 'hr_review', review!.id)

    return { message: 'You can write the review now.' }
  })

/** The employee signs that they have read it, in their own sign-in or with the reviewer present. */
export const signReview = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const review = await one<Review>('forge_hr_reviews', session.organizationId, form.raw('id'))
    const person = session.person(review?.personnel_id)
    const mine = session.rights.self && person?.id === session.me?.id

    // Someone without a sign-in signs on the reviewer's screen.
    const together =
      Boolean(person) &&
      !person!.auth_user_id &&
      (review!.reviewer_id === session.me?.id || session.can('performance', person))

    if (!review || !person || !(mine || together) || review.status !== 'shared')
      fail('This review is not waiting for a signature.')
    if (!form.yes('read')) fail('Check the box to confirm the review has been read.')
    await write(
      db()
        .from('forge_hr_reviews')
        .update({
          status: 'complete',
          signed_name: form.need(form.text('signed_name', 'Full name', 160), 'Full name'),
          signed_at: new Date().toISOString(),
          employee_comment: form.text('employee_comment', 'Comments', 4000)
        })
        .eq('id', review!.id)
        .eq('organization_id', session.organizationId)
        .eq('status', 'shared')
    )
    await session.audit('review.signed', 'hr_review', review!.id, { in_person: together })

    return { message: 'Signed. This review is complete.' }
  })

export const cancelReview = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const review = await one<Review>('forge_hr_reviews', session.organizationId, form.raw('id'))
    const person = session.person(review?.personnel_id)

    if (!review || !person || !session.can('performance', person) || person.id === session.me?.id)
      fail("You can't cancel this review.")
    await write(
      db()
        .from('forge_hr_reviews')
        .update({ status: 'canceled' })
        .eq('id', review!.id)
        .eq('organization_id', session.organizationId)
    )
    await session.audit('review.canceled', 'hr_review', review!.id)

    return { message: 'Review canceled.' }
  })

export const saveGoal = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const id = form.id('id', 'Goal')
    const existing = id ? await one<Goal>('forge_hr_goals', session.organizationId, id) : null
    const personnelId = existing?.personnel_id || form.id('personnel_id', 'Employee')
    const mine = session.rights.self && personnelId === session.me?.id

    if (id && !existing) fail('That goal was not found.')
    if (!mine) staffOrSupervisor(session, personnelId, 'performance')

    const row = {
      title: form.need(form.text('title', 'Goal', 200), 'Goal'),
      detail: form.text('detail', 'Details'),
      due_on: form.day('due_on', 'Due'),
      progress: form.number('progress', 'Progress', { max: 100 }) || 0
    }

    await write(
      existing
        ? db()
            .from('forge_hr_goals')
            .update({ ...row, status: form.yes('drop') ? 'dropped' : row.progress === 100 ? 'done' : 'active' })
            .eq('id', existing.id)
            .eq('organization_id', session.organizationId)
        : db()
            .from('forge_hr_goals')
            .insert({
              ...row,
              status: row.progress === 100 ? 'done' : 'active',
              organization_id: session.organizationId,
              personnel_id: personnelId,
              created_by: session.userId
            })
    )

    return { message: 'Goal saved.' }
  })

export const saveReviewTemplate = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    if (!everyone(session.rights.performance)) fail('Only company-wide HR can change review forms.')
    const questions = parseQuestions(form.need(form.text('questions', 'Questions', 10000), 'Questions'))

    if (questions.length > 40) fail('Keep it to 40 questions.')
    const id = form.id('id', 'Review form')

    const row = {
      name: form.need(form.text('name', 'Name', 120), 'Name'),
      questions,
      self_review: form.yes('self_review')
    }

    const saved = await write(
      id
        ? db().from('forge_hr_review_templates').update(row).eq('id', id).eq('organization_id', session.organizationId)
        : db()
            .from('forge_hr_review_templates')
            .insert({ ...row, organization_id: session.organizationId })
    )

    await session.audit('review_form.saved', 'hr_review_template', saved.id, { questions: questions.length })

    return { message: 'Review form saved. Reviews already started keep their questions.' }
  })

export const archiveReviewTemplate = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    if (!everyone(session.rights.performance)) fail('Only company-wide HR can change review forms.')
    await write(
      db()
        .from('forge_hr_review_templates')
        .update({ archived_at: new Date().toISOString() })
        .eq('id', form.raw('id'))
        .eq('organization_id', session.organizationId)
    )

    return { message: 'Review form archived.' }
  })
