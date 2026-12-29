'use server'

import { db, everyone, type Journey, type JourneyStep, one, rpc, write } from '@/lib/forgeHr'
import { fail, hrAction, type HrValues, reachablePerson } from '@/lib/forgeHrAction'
import { notifyHr, supervisorUser } from '@/lib/forgeHrNotify'
import { FILE_CATEGORIES, PROFILE_FORMS, SEPARATION_TYPES, STEP_KINDS, STEP_OWNERS } from '@/lib/forgeHrRules'

/** Slice 49: onboarding and offboarding, and the checklists they start from. */

export const startJourney = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const person = reachablePerson(session, form.id('personnel_id', 'Employee'), 'manage')
    const offboarding = form.raw('kind') === 'offboarding'

    const anchor = form.need(
      form.day('anchor_on', offboarding ? 'Last day' : 'First day'),
      offboarding ? 'Last day' : 'First day'
    )

    const id = await rpc<string>('forge_hr_start_journey', {
      p_org: session.organizationId,
      p_actor: session.userId,
      p_personnel: person.id,
      p_checklist: form.need(form.id('checklist_id', 'Checklist'), 'Checklist'),
      p_anchor: anchor,
      p_separation_type: offboarding
        ? form.need(form.pick('separation_type', 'Why they are leaving', SEPARATION_TYPES), 'Why they are leaving')
        : null,
      p_reason: offboarding ? form.text('separation_reason', 'Details') : null,
      p_rehire: offboarding ? form.raw('rehire_eligible') === 'yes' : null
    })

    await session.audit(offboarding ? 'offboarding.started' : 'onboarding.started', 'hr_journey', id, {
      personnel_id: person.id
    })
    await notifyHr({
      organizationId: session.organizationId,
      event: 'journey_started',
      resource: { type: 'hr_journey', id },
      title: offboarding ? `Offboarding started for ${person.name}` : `Onboarding started for ${person.name}`,
      body: 'You have steps to finish. Open My Team to see them.',
      link: '/my-team',
      to: [supervisorUser(session.people, person)],
      actorUserId: session.userId
    })

    if (!offboarding) {
      await notifyHr({
        organizationId: session.organizationId,
        event: 'journey_started',
        resource: { type: 'hr_journey', id },
        title: `Welcome to ${session.organizationName}`,
        body: 'Your onboarding checklist is ready. Open My HR to get started.',
        link: '/my-hr',
        to: [person.auth_user_id],
        actorUserId: session.userId
      })
    }

    return { message: offboarding ? 'Offboarding started.' : 'Onboarding started.', href: '/hr/onboarding/' + id }
  })

/** HR finishes any step; supervisors and employees finish the ones that are theirs. */
const finish = async (values: HrValues, status: 'done' | 'skipped' | 'open') =>
  hrAction(values, async (session, form) => {
    const step = await one<JourneyStep>('forge_hr_journey_steps', session.organizationId, form.raw('id'))
    const journey = step && (await one<Journey>('forge_hr_journeys', session.organizationId, step.journey_id))
    const person = session.person(journey?.personnel_id)

    if (!step || !person) fail('That step was not found.')
    const hr = session.can('manage', person)
    const supervisor = step!.owner === 'supervisor' && session.team.has(person!.id)
    const employee = step!.owner === 'employee' && session.rights.self && session.me?.id === person!.id

    if (!hr && !(status === 'done' && (supervisor || employee))) fail('That step belongs to someone else.')
    if (employee && !hr && step!.step_kind !== 'task')
      fail('This step finishes on its own once the file, course or document is done.')
    await rpc('forge_hr_finish_step', {
      p_org: session.organizationId,
      p_actor: session.userId,
      p_step: step!.id,
      p_status: status,
      p_done_on: form.day('done_on', 'Date'),
      p_note: form.text('note', 'Note', 1000)
    })
    await session.audit('step.' + status, 'hr_journey_step', step!.id, {
      journey_id: step!.journey_id,
      title: step!.title
    })

    return { message: status === 'done' ? 'Done.' : status === 'skipped' ? 'Skipped.' : 'Reopened.' }
  })

export const finishStep = async (values: HrValues) => finish(values, 'done')
export const skipStep = async (values: HrValues) => finish(values, 'skipped')
export const reopenStep = async (values: HrValues) => finish(values, 'open')

export const cancelJourney = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const journey = await one<Journey>('forge_hr_journeys', session.organizationId, form.raw('id'))

    reachablePerson(session, journey?.personnel_id || null, 'manage')
    await write(
      db()
        .from('forge_hr_journeys')
        .update({ status: 'canceled' })
        .eq('id', journey!.id)
        .eq('organization_id', session.organizationId)
        .eq('status', 'active')
    )
    await session.audit(journey!.kind + '.canceled', 'hr_journey', journey!.id, null, form.text('note', 'Reason'))

    return { message: 'Canceled.' }
  })

export const finishSeparation = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const journey = await one<Journey>('forge_hr_journeys', session.organizationId, form.raw('id'))
    const person = reachablePerson(session, journey?.personnel_id || null, 'manage')

    await rpc('forge_hr_finish_separation', {
      p_org: session.organizationId,
      p_actor: session.userId,
      p_journey: journey!.id
    })
    await session.audit('offboarding.finished', 'personnel', person.id, {
      journey_id: journey!.id,
      termination_date: journey!.anchor_on
    })

    return { message: `${person.name}'s employment is ended on their personnel file.` }
  })

const settingsOnly = (session: Parameters<Parameters<typeof hrAction>[1]>[0]) => {
  if (!everyone(session.rights.manage)) fail('Only company-wide HR can change checklists.')
}

export const saveChecklist = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    settingsOnly(session)
    const id = form.id('id', 'Checklist')

    const row = {
      name: form.need(form.text('name', 'Name', 120), 'Name'),
      description: form.text('description', 'Description', 1000)
    }

    const saved = await write(
      id
        ? db().from('forge_hr_checklists').update(row).eq('id', id).eq('organization_id', session.organizationId)
        : db()
            .from('forge_hr_checklists')
            .insert({
              ...row,
              organization_id: session.organizationId,
              kind: form.raw('kind') === 'offboarding' ? 'offboarding' : 'onboarding'
            })
    )

    await session.audit('checklist.saved', 'hr_checklist', saved.id, row)

    return { message: 'Checklist saved.', ...(id ? {} : { href: '/hr/settings/checklists/' + saved.id }) }
  })

export const makeChecklistDefault = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    settingsOnly(session)
    const list = await one<any>('forge_hr_checklists', session.organizationId, form.raw('id'))

    if (!list || list.archived_at) fail('That checklist was not found.')
    await db()
      .from('forge_hr_checklists')
      .update({ is_default: false })
      .eq('organization_id', session.organizationId)
      .eq('kind', list.kind)
      .eq('is_default', true)
    await write(
      db()
        .from('forge_hr_checklists')
        .update({ is_default: true })
        .eq('id', list.id)
        .eq('organization_id', session.organizationId)
    )

    return { message: `${list.name} is now the usual checklist.` }
  })

export const archiveChecklist = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    settingsOnly(session)

    const list = await write(
      db()
        .from('forge_hr_checklists')
        .update({ archived_at: new Date().toISOString(), is_default: false })
        .eq('id', form.raw('id'))
        .eq('organization_id', session.organizationId)
    )

    await session.audit('checklist.archived', 'hr_checklist', list.id)

    return { message: 'Checklist archived. Ones already started keep going.', href: '/hr/settings/checklists' }
  })

export const saveChecklistItem = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    settingsOnly(session)
    const kind = form.need(form.pick('step_kind', 'Kind', STEP_KINDS), 'Kind')

    const row = {
      title: form.need(form.text('title', 'Step', 200), 'Step'),
      detail: form.text('detail', 'Instructions', 1000),
      step_kind: kind,
      owner: form.need(form.pick('owner', 'Who does it', STEP_OWNERS), 'Who does it'),
      due_days: form.number('due_days', 'Due', { min: -90, max: 365 }) || 0,
      profile_field: kind === 'form' ? form.pick('profile_field', 'Form', PROFILE_FORMS) : null,
      document_id: kind === 'document' ? form.need(form.id('document_id', 'Document'), 'Document') : null,
      course_id: kind === 'training' ? form.need(form.id('course_id', 'Course'), 'Course') : null,
      upload_category: kind === 'upload' ? form.pick('upload_category', 'File kind', FILE_CATEGORIES) || 'other' : null
    }

    const id = form.id('id', 'Step')
    const checklist = form.need(form.id('checklist_id', 'Checklist'), 'Checklist')

    if (id) {
      await write(
        db()
          .from('forge_hr_checklist_items')
          .update(row)
          .eq('id', id)
          .eq('checklist_id', checklist)
          .eq('organization_id', session.organizationId)
      )
    } else {
      const { data: last } = await db()
        .from('forge_hr_checklist_items')
        .select('sort_order')
        .eq('checklist_id', checklist)
        .order('sort_order', { ascending: false })
        .limit(1)

      await write(
        db()
          .from('forge_hr_checklist_items')
          .insert({
            ...row,
            checklist_id: checklist,
            organization_id: session.organizationId,
            sort_order: (last?.[0]?.sort_order || 0) + 10
          })
      )
    }

    return { message: 'Step saved.' }
  })

export const removeChecklistItem = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    settingsOnly(session)
    await write(
      db()
        .from('forge_hr_checklist_items')
        .delete()
        .eq('id', form.raw('id'))
        .eq('organization_id', session.organizationId)
    )

    return { message: 'Step removed.' }
  })
