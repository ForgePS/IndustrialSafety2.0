'use server'

import { db, everyone, type Absence, type AttendanceEntry, type LeaveRequest, one, rpc, write } from '@/lib/forgeHr'
import { fail, hrAction, type HrValues, reachablePerson, staffOrSupervisor } from '@/lib/forgeHrAction'
import { holdersOf, notifyHr, supervisorUser } from '@/lib/forgeHrNotify'
import {
  ABSENCE_REASONS,
  ABSENCE_SCHEDULES,
  ATTENDANCE_KINDS,
  daySpan,
  EMPLOYMENT_TYPES,
  isDay,
  LEAVE_COLORS,
  usHolidays
} from '@/lib/forgeHrRules'

/** Slice 49: time off, leaves of absence and attendance. Balances, overlaps and who may decide are checked in the database. */

/** An employee asks for their own time off. */
export const requestLeave = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const me =
      session.rights.self && session.me
        ? session.me
        : fail("Your sign-in isn't linked to a personnel file. Ask HR to link it.")

    const start = form.need(form.day('start_on', 'First day'), 'First day')
    const end = form.day('end_on', 'Last day') || start

    const id = await rpc<string>('forge_hr_request_leave', {
      p_org: session.organizationId,
      p_actor: session.userId,
      p_personnel: me.id,
      p_type: form.need(form.id('leave_type_id', 'Kind'), 'Kind'),
      p_start: start,
      p_end: end,
      p_partial: form.number('partial_hours', 'Hours', { max: 24 }),
      p_note: form.text('note', 'Note'),
      p_by_hr: false,
      p_override: false
    })

    await session.audit('leave.requested', 'hr_leave_request', id, { start_on: start, end_on: end })
    const supervisor = supervisorUser(session.people, me)

    await notifyHr({
      organizationId: session.organizationId,
      event: 'leave_requested',
      resource: { type: 'hr_leave_request', id },
      title: `${me.name} asked for time off`,
      body: `${daySpan(start, end)}. Approve or deny it in Forge.`,
      link: supervisor ? '/my-team' : '/hr/time-off',
      to: supervisor ? [supervisor] : () => holdersOf(session.organizationId, 'timeOff', me),
      actorUserId: session.userId
    })

    return { message: 'Request sent.' }
  })

/** HR or a supervisor enters time off for someone, approved right away. */
export const enterLeave = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const person = staffOrSupervisor(session, form.id('personnel_id', 'Employee'), 'timeOff')
    const start = form.need(form.day('start_on', 'First day'), 'First day')

    if (person.id === session.me?.id) fail('Ask for your own time off under My HR.')

    const id = await rpc<string>('forge_hr_request_leave', {
      p_org: session.organizationId,
      p_actor: session.userId,
      p_personnel: person.id,
      p_type: form.need(form.id('leave_type_id', 'Kind'), 'Kind'),
      p_start: start,
      p_end: form.day('end_on', 'Last day') || start,
      p_partial: form.number('partial_hours', 'Hours', { max: 24 }),
      p_note: form.text('note', 'Note'),
      p_by_hr: true,
      p_override: form.yes('override') && session.can('timeOff', person)
    })

    await rpc('forge_hr_decide_leave', {
      p_org: session.organizationId,
      p_actor: session.userId,
      p_request: id,
      p_approve: true,
      p_note: null
    })
    await session.audit('leave.entered', 'hr_leave_request', id, { personnel_id: person.id })

    return { message: 'Time off entered.' }
  })

const decide = async (values: HrValues, approve: boolean) =>
  hrAction(values, async (session, form) => {
    const request = await one<LeaveRequest>('forge_hr_leave_requests', session.organizationId, form.raw('id'))
    const person = staffOrSupervisor(session, request?.personnel_id || null, 'timeOff')

    await rpc('forge_hr_decide_leave', {
      p_org: session.organizationId,
      p_actor: session.userId,
      p_request: request!.id,
      p_approve: approve,
      p_note: form.text('note', 'Note')
    })
    await session.audit(approve ? 'leave.approved' : 'leave.denied', 'hr_leave_request', request!.id, {
      personnel_id: person.id
    })
    await notifyHr({
      organizationId: session.organizationId,
      event: 'leave_decided',
      resource: { type: 'hr_leave_request', id: request!.id },
      title: approve ? 'Your time off was approved' : 'Your time off was not approved',
      body: `${daySpan(request!.start_on, request!.end_on)}.`,
      link: '/my-hr/time-off',
      to: [person.auth_user_id],
      actorUserId: session.userId
    })

    return { message: approve ? 'Approved.' : 'Denied. The employee can see why.' }
  })

export const approveLeave = async (values: HrValues) => decide(values, true)
export const denyLeave = async (values: HrValues) => decide(values, false)

export const cancelLeave = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const request = await one<LeaveRequest>('forge_hr_leave_requests', session.organizationId, form.raw('id'))
    const person = session.person(request?.personnel_id)
    const mine = Boolean(person) && person!.id === session.me?.id
    const byHr = Boolean(person) && !mine && session.can('timeOff', person)

    if (!request || !person || (!mine && !byHr)) fail("You can't cancel this time off.")
    await rpc('forge_hr_cancel_leave', {
      p_org: session.organizationId,
      p_actor: session.userId,
      p_request: request!.id,
      p_by_hr: byHr
    })
    await session.audit('leave.canceled', 'hr_leave_request', request!.id, { personnel_id: person!.id })

    return { message: 'Canceled. Any hours taken are back in the balance.' }
  })

export const adjustBalance = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const person = reachablePerson(session, form.id('personnel_id', 'Employee'), 'timeOff')

    if (person.id === session.me?.id) fail("You can't adjust your own balance.")
    const count = form.need(form.number('hours', 'Hours', { min: -2080, max: 2080 }), 'Hours')

    if (!count) fail('Enter hours to add, or a minus number to take away.')

    const row = await write(
      db()
        .from('forge_hr_leave_ledger')
        .insert({
          organization_id: session.organizationId,
          personnel_id: person.id,
          leave_type_id: form.need(form.id('leave_type_id', 'Kind'), 'Kind'),
          entry_on: session.today,
          hours: count,
          kind: 'adjustment',
          note: form.need(form.text('note', 'Reason', 500), 'Reason'),
          created_by: session.userId
        })
    )

    await session.audit(
      'leave.balance_adjusted',
      'personnel',
      person.id,
      { hours: count, leave_type_id: row.leave_type_id },
      row.note
    )

    return { message: 'Balance adjusted.' }
  })

/** Starting balances for many people at once: values are `hours:<personnel id>`. */
export const enterStartingBalances = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const type = form.need(form.id('leave_type_id', 'Kind'), 'Kind')

    const rows = Object.keys(values)
      .filter(key => key.startsWith('hours:') && form.raw(key))
      .map(key => {
        const person = reachablePerson(session, key.slice(6), 'timeOff')

        if (person.id === session.me?.id)
          fail("You can't enter your own balance. Leave your row blank and ask someone else.")

        return { person, hours: form.number(key, person.name, { min: -2080, max: 2080 }) || 0 }
      })
      .filter(row => row.hours)

    if (!rows.length) fail('Enter hours for at least one person.')

    const { error } = await db()
      .from('forge_hr_leave_ledger')
      .insert(
        rows.map(row => ({
          organization_id: session.organizationId,
          personnel_id: row.person.id,
          leave_type_id: type,
          entry_on: session.today,
          hours: row.hours,
          kind: 'adjustment',
          note: 'Starting balance',
          created_by: session.userId
        }))
      )

    if (error) fail('The balances could not be saved. Try again.')
    await session.audit('leave.starting_balances', 'hr_leave_type', type, { people: rows.length })

    return {
      message: `Balances added for ${rows.length} ${rows.length === 1 ? 'person' : 'people'}.`,
      href: '/hr/time-off/balances?type=' + type
    }
  })

export const runAccruals = async (values: HrValues) =>
  hrAction(values, async session => {
    if (!everyone(session.rights.timeOff)) fail('Only company-wide HR can do that.')
    const count = await rpc<number>('forge_hr_run_accruals', { p_org: session.organizationId })

    return {
      message: count ? `${count} balance ${count === 1 ? 'entry' : 'entries'} added.` : 'Balances are up to date.'
    }
  })

export const saveLeaveType = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    if (!everyone(session.rights.timeOff)) fail('Only company-wide HR can change time off rules.')
    const accrual = form.pick('accrual', 'Earned', [{ key: 'none' }, { key: 'yearly' }, { key: 'monthly' }]) || 'none'

    const tiers = (form.text('tiers', 'Hours per year') || '')
      .split(/\r?\n|;/)
      .map(line => line.trim())
      .filter(Boolean)
      .map(line => {
        const match = line.match(/^(\d+)\s*[:=,\s]\s*(\d+(?:\.\d+)?)$/)

        return match
          ? { min_years: Number(match[1]), hours_per_year: Number(match[2]) }
          : fail(`"${line}" isn't "years: hours". For example: 2: 80`)
      })

    if (accrual !== 'none' && !tiers.length) fail('Enter how many hours are earned each year.')
    if (new Set(tiers.map(tier => tier.min_years)).size !== tiers.length)
      fail('Each number of years can be listed once.')
    const types = EMPLOYMENT_TYPES.map(type => type.key).filter(key => form.yes('type_' + key))

    const row = {
      name: form.need(form.text('name', 'Name', 80), 'Name'),
      color: LEAVE_COLORS.find(color => color === form.raw('color')) || 'violet',
      is_paid: form.yes('is_paid'),
      tracks_balance: accrual !== 'none' || form.yes('tracks_balance'),
      allow_negative: form.yes('allow_negative'),
      is_protected: form.yes('is_protected'),
      accrual,
      accrual_start_on: form.day('accrual_start_on', 'Starts earning on') || session.today,
      waiting_days: form.number('waiting_days', 'Waiting period', { max: 730 }) || 0,
      employment_types: types.length ? types : ['full_time'],
      max_balance: form.number('max_balance', 'Most that can be held', { max: 5000 }) || null,
      carryover_max: form.number('carryover_max', 'Most that carries over', { max: 5000 }),
      notice_days: form.number('notice_days', "Days' notice", { max: 365 }) || 0,
      payroll_code: form.text('payroll_code', 'Payroll code', 20)
    }

    const id = form.id('id', 'Kind')

    const saved = await write(
      id
        ? db().from('forge_hr_leave_types').update(row).eq('id', id).eq('organization_id', session.organizationId)
        : db()
            .from('forge_hr_leave_types')
            .insert({ ...row, organization_id: session.organizationId })
    )

    await db()
      .from('forge_hr_leave_tiers')
      .delete()
      .eq('leave_type_id', saved.id)
      .eq('organization_id', session.organizationId)

    if (tiers.length) {
      const { error } = await db()
        .from('forge_hr_leave_tiers')
        .insert(tiers.map(tier => ({ ...tier, leave_type_id: saved.id, organization_id: session.organizationId })))

      if (error) fail('The hours per year could not be saved. Check them and try again.')
    }

    await session.audit('leave_type.saved', 'hr_leave_type', saved.id, row)

    return { message: 'Saved.' }
  })

export const archiveLeaveType = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    if (!everyone(session.rights.timeOff)) fail('Only company-wide HR can change time off rules.')

    const row = await write(
      db()
        .from('forge_hr_leave_types')
        .update({ archived_at: new Date().toISOString() })
        .eq('id', form.raw('id'))
        .eq('organization_id', session.organizationId)
    )

    await session.audit('leave_type.archived', 'hr_leave_type', row.id)

    return { message: `${row.name} is no longer offered.` }
  })

export const saveHoliday = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    if (!everyone(session.rights.timeOff)) fail('Only company-wide HR can change holidays.')

    const row = await write(
      db()
        .from('forge_hr_holidays')
        .insert({
          organization_id: session.organizationId,
          name: form.need(form.text('name', 'Name', 80), 'Name'),
          holiday_on: form.need(form.day('holiday_on', 'Date'), 'Date'),
          hours: form.number('hours', 'Paid hours', { max: 24 }) ?? 8,
          location_id: form.id('location_id', 'Location')
        })
    )

    await session.audit('holiday.added', 'hr_holiday', row.id, { holiday_on: row.holiday_on })

    return { message: 'Holiday added.' }
  })

export const addUsHolidays = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    if (!everyone(session.rights.timeOff)) fail('Only company-wide HR can change holidays.')
    const year = form.need(form.number('year', 'Year', { min: 2020, max: 2100 }), 'Year')

    const { data: existing } = await db()
      .from('forge_hr_holidays')
      .select('holiday_on')
      .eq('organization_id', session.organizationId)
      .is('location_id', null)
      .gte('holiday_on', `${year - 1}-12-25`)
      .lte('holiday_on', `${year}-12-31`)

    const taken = new Set(((existing || []) as any[]).map(row => row.holiday_on))
    const rows = usHolidays(year).filter(holiday => !taken.has(holiday.day))

    if (rows.length) {
      const { error } = await db()
        .from('forge_hr_holidays')
        .insert(
          rows.map(holiday => ({
            organization_id: session.organizationId,
            name: holiday.name,
            holiday_on: holiday.day,
            hours: session.settings.hours_per_day
          }))
        )

      if (error) fail('The holidays could not be added. Try again.')
    }

    return {
      message: rows.length
        ? `${rows.length} holidays added for ${year}.`
        : `Those holidays are already on the ${year} list.`
    }
  })

export const removeHoliday = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    if (!everyone(session.rights.timeOff)) fail('Only company-wide HR can change holidays.')
    await write(
      db().from('forge_hr_holidays').delete().eq('id', form.raw('id')).eq('organization_id', session.organizationId)
    )

    return { message: 'Holiday removed.' }
  })

export const saveAbsence = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const id = form.id('id', 'Leave')
    const existing = id ? await one<Absence>('forge_hr_absences', session.organizationId, id) : null
    const person = reachablePerson(session, existing?.personnel_id || form.id('personnel_id', 'Employee'), 'timeOff')

    if (person.id === session.me?.id) fail('Someone else has to keep your own leave record.')
    if (existing && existing.status !== 'open') fail('This leave has ended.')
    const reason = form.need(form.pick('reason', 'Reason', ABSENCE_REASONS), 'Reason')

    const row = {
      reason,
      schedule: form.pick('schedule', 'Schedule', ABSENCE_SCHEDULES) || 'continuous',
      start_on: form.need(form.day('start_on', 'First day'), 'First day'),
      expected_return_on: form.day('expected_return_on', 'Expected back'),
      is_protected: form.yes('is_protected'),
      hours_allowed: form.number('hours_allowed', 'Hours allowed', { max: 5000 }) || null,
      certification_due_on: form.day('certification_due_on', 'Certification due'),
      certification_received_on: form.day('certification_received_on', 'Certification received'),
      notes: form.text('notes', 'Notes', 4000)
    }

    const saved = await write<Absence>(
      existing
        ? db().from('forge_hr_absences').update(row).eq('id', existing.id).eq('organization_id', session.organizationId)
        : db()
            .from('forge_hr_absences')
            .insert({
              ...row,
              organization_id: session.organizationId,
              personnel_id: person.id,
              created_by: session.userId
            })
    )

    // The personnel file shows "Leave" while someone is out on a continuous leave that has started.
    if (saved.schedule === 'continuous' && saved.start_on <= session.today && person.employment_status === 'active') {
      await db()
        .from('forge_personnel')
        .update({ employment_status: 'leave', updated_by: session.userId })
        .eq('id', person.id)
        .eq('organization_id', session.organizationId)
    }

    await session.audit(existing ? 'absence.updated' : 'absence.opened', 'hr_absence', saved.id, {
      personnel_id: person.id
    })

    return { message: 'Leave saved.' }
  })

export const endAbsence = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const existing = await one<Absence>('forge_hr_absences', session.organizationId, form.raw('id'))
    const person = reachablePerson(session, existing?.personnel_id || null, 'timeOff')

    if (person.id === session.me?.id) fail('Someone else has to keep your own leave record.')
    const returned = form.need(form.day('returned_on', 'Back at work on'), 'Back at work on')

    await write(
      db()
        .from('forge_hr_absences')
        .update({ status: 'ended', returned_on: returned })
        .eq('id', existing!.id)
        .eq('organization_id', session.organizationId)
        .eq('status', 'open')
    )

    if (person.employment_status === 'leave') {
      await db()
        .from('forge_personnel')
        .update({ employment_status: 'active', updated_by: session.userId })
        .eq('id', person.id)
        .eq('organization_id', session.organizationId)
    }

    await session.audit('absence.ended', 'hr_absence', existing!.id, { personnel_id: person.id, returned_on: returned })

    return { message: `${person.name} is back at work.` }
  })

export const recordAttendance = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const person = staffOrSupervisor(session, form.id('personnel_id', 'Employee'), 'timeOff')

    if (person.id === session.me?.id) fail("You can't record your own attendance.")

    const row = await write<AttendanceEntry>(
      db()
        .from('forge_hr_attendance')
        .insert({
          organization_id: session.organizationId,
          personnel_id: person.id,
          event_on: form.need(form.day('event_on', 'Date'), 'Date'),
          kind: form.need(form.pick('kind', 'What happened', ATTENDANCE_KINDS), 'What happened'),
          minutes: form.number('minutes', 'Minutes', { min: 1, max: 1440 }),
          excused: form.yes('excused'),
          protected_leave: form.yes('protected_leave'),
          note: form.text('note', 'Note', 1000),
          created_by: session.userId
        })
    )

    await session.audit('attendance.recorded', 'hr_attendance', row.id, {
      personnel_id: person.id,
      kind: row.kind,
      points: row.points
    })

    return {
      message: Number(row.points)
        ? `Recorded: ${Number(row.points)} ${Number(row.points) === 1 ? 'point' : 'points'}.`
        : 'Recorded with no points.'
    }
  })

export const removeAttendance = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const entry = await one<AttendanceEntry>('forge_hr_attendance', session.organizationId, form.raw('id'))
    const person = reachablePerson(session, entry?.personnel_id || null, 'timeOff')

    await write(
      db()
        .from('forge_hr_attendance')
        .update({
          removed_at: new Date().toISOString(),
          removed_by: session.userId,
          removed_reason: form.need(form.text('note', 'Reason', 1000), 'Reason')
        })
        .eq('id', entry!.id)
        .eq('organization_id', session.organizationId)
        .is('removed_at', null)
    )
    await session.audit('attendance.removed', 'hr_attendance', entry!.id, { personnel_id: person.id })

    return { message: 'Removed. Its points no longer count.' }
  })

/** What a request would use, for the form: scheduled hours and what is available by then. */
export const previewLeave = async (typeId: string, start: string, end: string) => {
  const { hrSession } = await import('@/lib/forgeHr')
  const session = await hrSession()

  if (
    !session?.me ||
    !session.rights.self ||
    !isDay(start) ||
    !isDay(end) ||
    end < start ||
    !/^[0-9a-f-]{36}$/i.test(typeId)
  )
    return null
  const type = await one<{ tracks_balance: boolean }>('forge_hr_leave_types', session.organizationId, typeId)

  if (!type) return null

  try {
    const [hours, available] = await Promise.all([
      rpc<number>('forge_hr_scheduled_hours', {
        p_org: session.organizationId,
        p_personnel: session.me.id,
        p_from: start,
        p_to: end
      }),
      type.tracks_balance
        ? rpc<number>('forge_hr_available_on', { p_personnel: session.me.id, p_type: typeId, p_on: start })
        : null
    ])

    return { hours: Number(hours), available: available === null ? null : Number(available) }
  } catch {
    return null
  }
}
