'use server'

import { canWorkCase, db, everyone, friendly, type HrCase, type HrSession, loadCase, rpc, write } from '@/lib/forgeHr'
import { fail, hrAction, type HrValues } from '@/lib/forgeHrAction'
import { holdersOf, notifyHr } from '@/lib/forgeHrNotify'
import { CASE_KINDS, CASE_ROLES, OUTCOMES, SEVERITIES } from '@/lib/forgeHrRules'

/**
 * Slice 49: employee relations cases. What a case says never goes into the audit log or a notice. An anonymous report
 * stores nothing about who sent it.
 */

const workable = async (session: HrSession, id: string) => {
  const item = await loadCase(session.organizationId, id)

  return item && session.rights.cases && canWorkCase(session, item) ? item : fail('That case was not found.')
}

const note = (session: HrSession, caseId: string, kind: string, body: string, shared = false) =>
  write(
    db().from('forge_hr_case_notes').insert({
      organization_id: session.organizationId,
      case_id: caseId,
      kind,
      body,
      shared,
      created_by: session.userId
    })
  )

const addPeople = async (session: HrSession, caseId: string, people: { id: string; role: string }[]) => {
  if (!people.length) return

  const { error } = await db()
    .from('forge_hr_case_people')
    .insert(
      people.map(person => ({
        organization_id: session.organizationId,
        case_id: caseId,
        personnel_id: person.id,
        role: person.role
      }))
    )

  if (error) fail(friendly(error))
}

/** Case workers to tell, leaving out anyone the case is about. */
const workers = async (session: HrSession, item: { location_id: string | null }, about: (string | null)[]) => {
  const excluded = about.map(id => session.person(id)?.auth_user_id)

  return (await holdersOf(session.organizationId, 'cases', item)).filter(id => !excluded.includes(id))
}

export const openCase = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    if (!session.rights.cases) fail("You can't open cases.")
    const about = form.id('about_id', 'Who it is about')
    const reporter = form.id('reported_by_id', 'Reported by')
    const location = session.person(about)?.location_id || session.person(reporter)?.location_id || null

    if (about && about === session.me?.id) fail('Someone else has to open a case about you.')
    if (!everyone(session.rights.cases) && !session.can('cases', { location_id: location }))
      fail('Choose someone at your location.')

    const item = await write(
      db()
        .from('forge_hr_cases')
        .insert({
          organization_id: session.organizationId,
          case_number: await rpc<string>('forge_hr_next_number', { p_org: session.organizationId, p_kind: 'ER' }),
          kind: form.need(form.pick('kind', 'Kind', CASE_KINDS), 'Kind'),
          title: form.need(form.text('title', 'Title', 200), 'Title'),
          detail: form.need(form.text('detail', 'What happened', 10000), 'What happened'),
          severity: form.pick('severity', 'Priority', SEVERITIES) || 'normal',
          due_on: form.day('due_on', 'Due'),
          reported_by_id: reporter,
          location_id: location,
          assigned_to: session.userId,
          created_by: session.userId
        })
    )

    await addPeople(session, item.id, [
      ...(about ? [{ id: about, role: 'about' }] : []),
      ...(reporter ? [{ id: reporter, role: 'reported' }] : [])
    ])
    await session.audit('case.opened', 'hr_case', item.id, { case_number: item.case_number })

    return { message: `${item.case_number} opened.`, href: '/hr/cases/' + item.id }
  })

/** An employee writes to HR, by name or anonymously. */
export const contactHr = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const me =
      session.rights.self && session.me
        ? session.me
        : fail("Your sign-in isn't linked to a personnel file. Talk to HR directly.")

    const anonymous = form.yes('anonymous')
    const about = form.id('about_id', 'Who it is about')

    if (about === me.id) fail('Leave "Who it is about" blank when it is about you.')
    const kind = form.need(form.pick('kind', 'Kind', CASE_KINDS), 'Kind')

    const item = await write(
      db()
        .from('forge_hr_cases')
        .insert({
          organization_id: session.organizationId,
          case_number: await rpc<string>('forge_hr_next_number', { p_org: session.organizationId, p_kind: 'ER' }),
          kind,
          title: form.need(form.text('title', 'Subject', 200), 'Subject'),
          detail: form.need(
            form.text('detail', 'What would you like HR to know', 10000),
            'What would you like HR to know'
          ),
          severity: kind === 'harassment' ? 'high' : 'normal',
          source: anonymous ? 'anonymous' : 'employee',
          reported_by_id: anonymous ? null : me.id,
          location_id: anonymous ? null : me.location_id,
          created_by: anonymous ? null : session.userId
        })
    )

    await addPeople(session, item.id, [
      ...(about ? [{ id: about, role: 'about' }] : []),
      ...(anonymous ? [] : [{ id: me.id, role: 'reported' }])
    ])
    if (!anonymous) await session.audit('case.reported', 'hr_case', item.id, { case_number: item.case_number })
    await notifyHr({
      organizationId: session.organizationId,
      event: 'case_opened',
      resource: { type: 'hr_case', id: item.id },
      title: `New HR case ${item.case_number}`,
      body: 'Open it in Forge to read it.',
      link: '/hr/cases/' + item.id,
      to: () => workers(session, item, [about]),
      actorUserId: null
    })

    return { message: anonymous ? 'Sent to HR without your name.' : 'Sent to HR.' }
  })

export const addCaseNote = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const item = await workable(session, form.raw('id'))

    if (item.status === 'closed') fail('This case is closed. Reopen it to add a note.')
    const shared = form.yes('shared') && Boolean(item.reported_by_id)

    await note(
      session,
      item.id,
      form.raw('kind') === 'interview' ? 'interview' : 'note',
      form.need(form.text('body', 'Note', 10000), 'Note'),
      shared
    )
    if (item.status === 'open')
      await db()
        .from('forge_hr_cases')
        .update({ status: 'working' })
        .eq('id', item.id)
        .eq('organization_id', session.organizationId)

    if (shared) {
      await notifyHr({
        organizationId: session.organizationId,
        event: 'case_reply',
        resource: { type: 'hr_case', id: item.id },
        title: `HR replied to ${item.case_number}`,
        body: 'Open My HR to read it.',
        link: '/my-hr/contact',
        to: [session.person(item.reported_by_id)?.auth_user_id],
        actorUserId: session.userId
      })
    }

    return { message: shared ? 'Sent to the person who reported it.' : 'Note added.' }
  })

/** The person who reported a case by name writes back. */
export const replyToHr = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const item = await loadCase(session.organizationId, form.raw('id'))

    if (
      !item ||
      !session.rights.self ||
      !session.me ||
      item.reported_by_id !== session.me.id ||
      item.source !== 'employee'
    )
      fail('That message was not found.')
    if (item!.status === 'closed') fail('This one is closed. Send HR a new message.')
    await note(session, item!.id, 'note', form.need(form.text('body', 'Message', 10000), 'Message'), true)
    await notifyHr({
      organizationId: session.organizationId,
      event: 'case_reply',
      resource: { type: 'hr_case', id: item!.id },
      title: `New message on ${item!.case_number}`,
      body: 'Open it in Forge to read it.',
      link: '/hr/cases/' + item!.id,
      to: item!.assigned_to
        ? [item!.assigned_to]
        : () =>
            workers(
              session,
              item!,
              item!.people.filter(person => person.role === 'about').map(person => person.personnel_id)
            ),
      actorUserId: session.userId
    })

    return { message: 'Sent.' }
  })

export const updateCase = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const item = await workable(session, form.raw('id'))
    const assigned = form.id('assigned_to', 'Assigned to')

    if (
      assigned &&
      assigned !== item.assigned_to &&
      !(await holdersOf(session.organizationId, 'cases', item)).includes(assigned)
    )
      fail("That person can't work HR cases.")
    await write(
      db()
        .from('forge_hr_cases')
        .update({
          kind: form.need(form.pick('kind', 'Kind', CASE_KINDS), 'Kind'),
          severity: form.pick('severity', 'Priority', SEVERITIES) || item.severity,
          due_on: form.day('due_on', 'Due'),
          assigned_to: assigned
        })
        .eq('id', item.id)
        .eq('organization_id', session.organizationId)
    )
    await session.audit('case.updated', 'hr_case', item.id, { assigned_to: assigned })

    return { message: 'Case updated.' }
  })

export const addCasePerson = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const item = await workable(session, form.raw('id'))
    const person = form.need(form.id('personnel_id', 'Employee'), 'Employee')

    await addPeople(session, item.id, [{ id: person, role: form.need(form.pick('role', 'Part', CASE_ROLES), 'Part') }])
    await session.audit('case.person_added', 'hr_case', item.id)

    return { message: `${session.name(person)} added.` }
  })

export const closeCase = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const item: HrCase = await workable(session, form.raw('id'))
    const outcome = form.need(form.pick('outcome', 'Outcome', OUTCOMES), 'Outcome')

    await write(
      db()
        .from('forge_hr_cases')
        .update({
          status: 'closed',
          outcome,
          resolution: form.need(
            form.text('resolution', 'What was decided and done', 6000),
            'What was decided and done'
          ),
          closed_at: new Date().toISOString(),
          closed_by: session.userId
        })
        .eq('id', item.id)
        .eq('organization_id', session.organizationId)
        .neq('status', 'closed')
    )
    await note(session, item.id, 'status', 'Case closed')
    await session.audit('case.closed', 'hr_case', item.id, { outcome })

    return { message: 'Case closed.' }
  })

export const reopenCase = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const item = await workable(session, form.raw('id'))
    const why = form.need(form.text('note', 'Reason'), 'Reason')

    await write(
      db()
        .from('forge_hr_cases')
        .update({ status: 'working', closed_at: null, closed_by: null })
        .eq('id', item.id)
        .eq('organization_id', session.organizationId)
        .eq('status', 'closed')
    )
    await note(session, item.id, 'status', 'Case reopened: ' + why)
    await session.audit('case.reopened', 'hr_case', item.id)

    return { message: 'Case reopened.' }
  })
