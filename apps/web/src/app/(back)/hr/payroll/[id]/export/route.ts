import { NextResponse } from 'next/server'

import { csvResponse } from '@/lib/forgeCsv'
import { fetchAllRows } from '@/lib/forgeFetchAll'
import { db, everyone, hrSession, one, type PayrollRun } from '@/lib/forgeHr'
import { PAYROLL_HEADER, payrollRows } from '@/lib/forgeHrRules'

export const dynamic = 'force-dynamic'

/** Slice 49: the locked run as CSV, one row per employee and earning or deduction. Each download is audited. */
export const GET = async (_request: Request, { params }: { params: Promise<{ id: string }> }) => {
  const session = await hrSession()
  const { id } = await params

  const run =
    session && everyone(session.rights.payView)
      ? await one<PayrollRun>('forge_hr_payroll_runs', session.organizationId, id)
      : null

  if (!session || !run) return NextResponse.json({ error: 'Not found.' }, { status: 404 })
  if (run.status !== 'locked') return NextResponse.json({ error: 'Lock the run first.' }, { status: 409 })

  const lines = await fetchAllRows<any>(
    () =>
      db()
        .from('forge_hr_payroll_lines')
        .select('*')
        .eq('organization_id', session.organizationId)
        .eq('run_id', id)
        .order('employee_name')
        .order('id'),
    'Unable to load the payroll run'
  )

  await session.audit('payroll.exported', 'hr_payroll_run', id, { run_number: run.run_number, people: lines.length })

  return csvResponse(`payroll-${run.run_number}-${run.period_start}.csv`, PAYROLL_HEADER, payrollRows(run, lines))
}
