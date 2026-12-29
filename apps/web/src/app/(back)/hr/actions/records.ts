'use server'

import { canOpenFile, db, everyone, type HrFile, one, write } from '@/lib/forgeHr'
import { fail, hrAction, type HrValues, reachablePerson } from '@/lib/forgeHrAction'
import { PAY_FREQUENCIES, PROFILE_FORMS, WEEKDAYS } from '@/lib/forgeHrRules'

/** Slice 49: the employee's HR profile, files, and company HR settings. */

const days = (raw: (name: string) => boolean) => WEEKDAYS.map((_, index) => index).filter(index => raw('day_' + index))

export const saveProfile = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const person = reachablePerson(session, form.id('personnel_id', 'Employee'), 'manage')

    const row: Record<string, unknown> = {
      personnel_id: person.id,
      organization_id: session.organizationId,
      updated_by: session.userId,
      i9_reverify_on: form.day('i9_reverify_on', 'I-9 recheck')
    }

    for (const item of PROFILE_FORMS) row[item.key] = form.day(item.key, item.label)
    await write(db().from('forge_hr_profiles').upsert(row, { onConflict: 'personnel_id' }))
    await session.audit('profile.saved', 'personnel', person.id)

    return { message: 'Saved.' }
  })

export const saveSchedule = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const person = reachablePerson(session, form.id('personnel_id', 'Employee'), 'manage')
    const custom = form.raw('custom') === 'yes'
    const workdays = days(form.yes)

    if (custom && !workdays.length) fail('Choose at least one workday.')
    await write(
      db()
        .from('forge_hr_profiles')
        .upsert(
          {
            personnel_id: person.id,
            organization_id: session.organizationId,
            updated_by: session.userId,
            workdays: custom ? workdays : null,
            hours_per_day: custom
              ? form.need(form.number('hours_per_day', 'Hours a day', { min: 0.25, max: 24 }), 'Hours a day')
              : null
          },
          { onConflict: 'personnel_id' }
        )
    )
    await session.audit('schedule.saved', 'personnel', person.id)

    return { message: 'Schedule saved. It applies to new time off and payroll runs.' }
  })

export const saveSettings = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    if (!everyone(session.rights.manage)) fail('Only company-wide HR can change settings.')
    const workdays = days(form.yes)

    if (!workdays.length) fail('Choose at least one workday.')
    const step = (name: string, label: string) => form.number(name, label, { min: 0.25, max: 100 })

    const row = {
      workdays,
      hours_per_day: form.need(form.number('hours_per_day', 'Hours a day', { min: 0.25, max: 24 }), 'Hours a day'),
      pay_frequency: form.need(form.pick('pay_frequency', 'Pay schedule', PAY_FREQUENCIES), 'Pay schedule'),
      pay_period_start: form.need(form.day('pay_period_start', 'A pay period starts on'), 'A pay period starts on'),
      attendance_months: form.need(
        form.number('attendance_months', 'Points count for', { min: 1, max: 24 }),
        'Points count for'
      ),
      points_late: form.number('points_late', 'Late', { max: 20 }) ?? 0,
      points_left_early: form.number('points_left_early', 'Left early', { max: 20 }) ?? 0,
      points_absent: form.number('points_absent', 'Absent', { max: 20 }) ?? 0,
      points_no_show: form.number('points_no_show', 'No call, no show', { max: 20 }) ?? 0,
      step_coaching: step('step_coaching', 'Documented coaching'),
      step_verbal: step('step_verbal', 'Verbal warning'),
      step_written: step('step_written', 'Written warning'),
      step_final: step('step_final', 'Final written warning'),
      step_termination: step('step_termination', 'Termination review'),
      updated_by: session.userId,
      updated_at: new Date().toISOString()
    }

    const reached = [row.step_coaching, row.step_verbal, row.step_written, row.step_final, row.step_termination].filter(
      (value): value is number => value !== null
    )

    if (reached.some((value, index) => index > 0 && value <= reached[index - 1]!))
      fail('Each attendance step needs more points than the one before it.')
    await write(db().from('forge_hr_settings').update(row).eq('organization_id', session.organizationId))
    await session.audit('settings.saved', 'organization', session.organizationId, row)

    return { message: 'Settings saved. Points already recorded don’t change.' }
  })

export const archiveFile = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const file = await one<HrFile>('forge_hr_files', session.organizationId, form.raw('id'))

    const owner = file?.personnel_id
      ? session.can('manage', session.person(file.personnel_id))
      : Boolean(file) && (await canOpenFile(session, file!))

    if (!file || !owner) fail("You can't remove this file.")
    await write(
      db()
        .from('forge_hr_files')
        .update({ archived_at: new Date().toISOString(), archived_by: session.userId })
        .eq('id', file!.id)
        .eq('organization_id', session.organizationId)
        .is('archived_at', null)
    )
    await session.audit('file.archived', 'hr_file', file!.id, { category: file!.category })

    return { message: 'File archived.' }
  })
