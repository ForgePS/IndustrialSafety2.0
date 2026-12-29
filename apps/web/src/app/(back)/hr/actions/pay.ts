'use server'

import {
  db,
  type Enrollment,
  everyone,
  friendly,
  one,
  type Pay,
  type PayrollRun,
  type Plan,
  rpc,
  write
} from '@/lib/forgeHr'
import { fail, hrAction, type HrValues, reachablePerson } from '@/lib/forgeHrAction'
import { COVERAGES, PAY_REASONS, PAY_TYPES, PLAN_KINDS } from '@/lib/forgeHrRules'

/** Slice 49: pay history, benefits and payroll runs. Amounts are never written to the audit log. */

export const addPay = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const person = reachablePerson(session, form.id('personnel_id', 'Employee'), 'payManage')
    const type = form.need(form.pick('pay_type', 'Pay', PAY_TYPES), 'Pay')

    const row = await write<Pay>(
      db()
        .from('forge_hr_pay')
        .insert({
          organization_id: session.organizationId,
          personnel_id: person.id,
          effective_on: form.need(form.day('effective_on', 'Starts on'), 'Starts on'),
          pay_type: type,
          rate: form.need(form.number('rate', 'Amount', { min: 0.01, max: 5_000_000 }), 'Amount'),
          overtime_eligible: form.yes('overtime_eligible'),
          reason: form.need(form.pick('reason', 'Reason', PAY_REASONS), 'Reason'),
          note: form.text('note', 'Note', 1000),
          created_by: session.userId
        })
    )

    await session.audit('pay.added', 'hr_pay', row.id, { personnel_id: person.id, effective_on: row.effective_on })

    return { message: 'Pay saved.' }
  })

export const voidPay = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const pay = await one<Pay>('forge_hr_pay', session.organizationId, form.raw('id'))
    const person = reachablePerson(session, pay?.personnel_id || null, 'payManage')
    const reason = form.need(form.text('note', 'Reason', 1000), 'Reason')

    await write(
      db()
        .from('forge_hr_pay')
        .update({ voided_at: new Date().toISOString(), voided_by: session.userId, void_reason: reason })
        .eq('id', pay!.id)
        .eq('organization_id', session.organizationId)
    )
    await session.audit('pay.voided', 'hr_pay', pay!.id, { personnel_id: person.id }, reason)

    return { message: 'Entry voided. The one before it applies again.' }
  })

export const savePlan = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    if (!everyone(session.rights.payManage)) fail('Only company-wide HR can change benefit plans.')
    const id = form.id('id', 'Plan')

    const row = {
      kind: form.need(form.pick('kind', 'Kind', PLAN_KINDS), 'Kind'),
      name: form.need(form.text('name', 'Name', 120), 'Name'),
      provider: form.text('provider', 'Provider', 120),
      waiting_days: form.number('waiting_days', 'Waiting period', { max: 365 }) || 0,
      employee_cost: form.number('employee_cost', 'Employee pays', { max: 100_000 }) || 0,
      employer_cost: form.number('employer_cost', 'Company pays', { max: 100_000 }) || 0,
      payroll_code: form.text('payroll_code', 'Payroll code', 20),
      notes: form.text('notes', 'Notes', 1000)
    }

    const saved = await write(
      id
        ? db().from('forge_hr_benefit_plans').update(row).eq('id', id).eq('organization_id', session.organizationId)
        : db()
            .from('forge_hr_benefit_plans')
            .insert({ ...row, organization_id: session.organizationId })
    )

    await session.audit('benefit_plan.saved', 'hr_benefit_plan', saved.id, { name: row.name })

    return { message: 'Plan saved. People already enrolled keep their own costs.' }
  })

export const archivePlan = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    if (!everyone(session.rights.payManage)) fail('Only company-wide HR can change benefit plans.')

    const { count } = await db()
      .from('forge_hr_enrollments')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', session.organizationId)
      .eq('plan_id', form.raw('id'))
      .is('end_on', null)

    if (count) fail(`${count} people are still enrolled. End their enrollment first.`)
    await write(
      db()
        .from('forge_hr_benefit_plans')
        .update({ archived_at: new Date().toISOString() })
        .eq('id', form.raw('id'))
        .eq('organization_id', session.organizationId)
    )

    return { message: 'Plan archived.' }
  })

export const enroll = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const person = reachablePerson(session, form.id('personnel_id', 'Employee'), 'payManage')
    const plan = await one<Plan>('forge_hr_benefit_plans', session.organizationId, form.raw('plan_id'))

    if (!plan || plan.archived_at) fail('Choose a plan.')
    const coverage = form.need(form.pick('coverage', 'Coverage', COVERAGES), 'Coverage')
    const waived = coverage === 'waived'

    const row = await write<Enrollment>(
      db()
        .from('forge_hr_enrollments')
        .insert({
          organization_id: session.organizationId,
          personnel_id: person.id,
          plan_id: plan!.id,
          coverage,
          employee_cost: waived
            ? 0
            : (form.number('employee_cost', 'Employee pays', { max: 100_000 }) ?? plan!.employee_cost),
          employer_cost: waived
            ? 0
            : (form.number('employer_cost', 'Company pays', { max: 100_000 }) ?? plan!.employer_cost),
          start_on: form.need(form.day('start_on', 'Starts on'), 'Starts on'),
          created_by: session.userId
        })
    )

    await session.audit('benefit.enrolled', 'hr_enrollment', row.id, { personnel_id: person.id, plan_id: plan!.id })

    return { message: waived ? 'Waiver recorded.' : 'Enrolled.' }
  })

export const endEnrollment = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    const row = await one<Enrollment>('forge_hr_enrollments', session.organizationId, form.raw('id'))

    reachablePerson(session, row?.personnel_id || null, 'payManage')
    await write(
      db()
        .from('forge_hr_enrollments')
        .update({ end_on: form.need(form.day('end_on', 'Last day'), 'Last day') })
        .eq('id', row!.id)
        .eq('organization_id', session.organizationId)
        .is('end_on', null)
    )
    await session.audit('benefit.ended', 'hr_enrollment', row!.id, { personnel_id: row!.personnel_id })

    return { message: 'Enrollment ended.' }
  })

export const startPayroll = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    if (!everyone(session.rights.payManage)) fail('Only company-wide HR can run payroll.')

    const id = await rpc<string>('forge_hr_payroll_start', {
      p_org: session.organizationId,
      p_actor: session.userId,
      p_start: form.need(form.day('period_start', 'From'), 'From'),
      p_end: form.need(form.day('period_end', 'To'), 'To'),
      p_pay_on: form.need(form.day('pay_on', 'Pay date'), 'Pay date')
    })

    await session.audit('payroll.started', 'hr_payroll_run', id)

    return { message: 'Payroll run ready to check.', href: '/hr/payroll/' + id }
  })

const run = async (organizationId: string, id: string) =>
  (await one<PayrollRun>('forge_hr_payroll_runs', organizationId, id)) || fail('That payroll run was not found.')

export const refreshPayroll = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    if (!everyone(session.rights.payManage)) fail('Only company-wide HR can run payroll.')
    const item = await run(session.organizationId, form.raw('id'))
    const count = await rpc<number>('forge_hr_payroll_fill', { p_org: session.organizationId, p_run: item.id })

    return { message: `Filled in again for ${count} people.` }
  })

/** Hours typed on the run: values are `<regular|overtime|holiday>:<line id>`. */
export const savePayrollHours = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    if (!everyone(session.rights.payManage)) fail('Only company-wide HR can run payroll.')
    const item = await run(session.organizationId, form.raw('id'))
    const changes = new Map<string, Record<string, number>>()

    for (const key of Object.keys(values)) {
      const match = key.match(/^(regular|overtime|holiday):([0-9a-f-]{36})$/i)

      if (!match) continue
      changes.set(match[2]!, {
        ...changes.get(match[2]!),
        [match[1] + '_hours']: form.number(key, 'Hours', { max: 744 }) || 0
      })
    }

    for (const [id, row] of changes) {
      const { error } = await db()
        .from('forge_hr_payroll_lines')
        .update(row)
        .eq('id', id)
        .eq('run_id', item.id)
        .eq('organization_id', session.organizationId)

      if (error) fail(friendly(error))
    }

    return { message: changes.size ? 'Hours saved.' : 'Nothing to save.' }
  })

export const lockPayroll = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    if (!everyone(session.rights.payManage)) fail('Only company-wide HR can run payroll.')
    const item = await run(session.organizationId, form.raw('id'))

    await rpc('forge_hr_payroll_lock', { p_org: session.organizationId, p_actor: session.userId, p_run: item.id })
    await session.audit('payroll.locked', 'hr_payroll_run', item.id, { run_number: item.run_number })

    return { message: 'Locked. Download the file for your payroll provider.' }
  })

export const voidPayroll = async (values: HrValues) =>
  hrAction(values, async (session, form) => {
    if (!everyone(session.rights.payManage)) fail('Only company-wide HR can run payroll.')
    const item = await run(session.organizationId, form.raw('id'))
    const reason = form.need(form.text('note', 'Reason', 1000), 'Reason')

    await write(
      db()
        .from('forge_hr_payroll_runs')
        .update({ status: 'voided', void_reason: reason })
        .eq('id', item.id)
        .eq('organization_id', session.organizationId)
    )
    await session.audit('payroll.voided', 'hr_payroll_run', item.id, { run_number: item.run_number }, reason)

    return { message: 'Run voided.', href: '/hr/payroll' }
  })
