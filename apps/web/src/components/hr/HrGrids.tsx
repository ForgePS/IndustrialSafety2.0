'use client'

import { useMemo, useState } from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { TbSearch } from 'react-icons/tb'
import { Button } from '@repo/ui/components/ui/button'
import { Card } from '@repo/ui/components/ui/card'

import { savePayrollHours } from '@/app/(back)/hr/actions/pay'
import { enterStartingBalances } from '@/app/(back)/hr/actions/timeOff'
import { estimatedGross, hours, money, type PayrollLine } from '@/lib/forgeHrRules'

import { Pill, TableBox, Who } from './HrBits'
import { useHrAction } from './HrForm'

/** Slice 49: the three big tables: the people list, starting balances and payroll hours. */

const box = 'border-input bg-card h-9 rounded-md border px-2 text-right text-sm tabular-nums'
const STEP = 100

const Search = ({ value, onChange, label }: { value: string; onChange: (value: string) => void; label: string }) => (
  <label className='border-input bg-card flex min-w-0 flex-1 basis-60 items-center gap-2 rounded-md border px-3'>
    <TbSearch className='text-textSecondary shrink-0' />
    <span className='sr-only'>{label}</span>
    <input
      value={value}
      onChange={event => onChange(event.target.value)}
      placeholder={label}
      className='h-[38px] w-full min-w-0 bg-transparent text-sm outline-none'
    />
  </label>
)

export type PeopleRow = {
  id: string
  name: string
  number: string | null
  job: string
  department: string
  location: string
  supervisor: string
  type: string
  hired: string
  tenure: string
  status: { label: string; tone: string }
  flags: { label: string; tone: string }[]
}

export const PeopleGrid = ({ rows, initial = '' }: { rows: PeopleRow[]; initial?: string }) => {
  const [search, setSearch] = useState(initial)
  const [department, setDepartment] = useState('')
  const [status, setStatus] = useState('')
  const [shown, setShown] = useState(STEP)
  const options = (key: 'department') => [...new Set(rows.map(row => row[key]).filter(Boolean))].sort()

  const found = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean)

    return rows.filter(
      row =>
        (!department || row.department === department) &&
        (!status || (status === 'flagged' ? row.flags.length > 0 : row.status.label === status)) &&
        words.every(word =>
          [row.name, row.number, row.job, row.department, row.location, row.supervisor]
            .join(' ')
            .toLowerCase()
            .includes(word)
        )
    )
  }, [rows, search, department, status])

  return (
    <div className='flex flex-col gap-4'>
      <Card className='flex flex-wrap gap-3 p-4'>
        <Search value={search} onChange={setSearch} label='Search name, number, job or supervisor' />
        <select
          aria-label='Department'
          value={department}
          onChange={event => setDepartment(event.target.value)}
          className='border-input bg-card h-[38px] rounded-md border px-3 text-sm'
        >
          <option value=''>All departments</option>
          {options('department').map(name => (
            <option key={name}>{name}</option>
          ))}
        </select>
        <select
          aria-label='Status'
          value={status}
          onChange={event => setStatus(event.target.value)}
          className='border-input bg-card h-[38px] rounded-md border px-3 text-sm'
        >
          <option value=''>All statuses</option>
          <option value='flagged'>Needs attention</option>
          {[...new Set(rows.map(row => row.status.label))].map(name => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </Card>
      <Card className='overflow-hidden' data-people-grid>
        <TableBox>
          <thead>
            <tr>
              <th>Employee</th>
              <th>Department</th>
              <th>Supervisor</th>
              <th>With us</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {found.slice(0, shown).map(row => (
              <tr key={row.id} className='hover:bg-muted/40'>
                <td>
                  <Who
                    name={row.name}
                    href={'/hr/people/' + row.id}
                    detail={[row.job, row.number && '#' + row.number].filter(Boolean).join(' · ')}
                  />
                </td>
                <td>
                  {row.department || 'None'}
                  <span className='text-textSecondary block text-xs'>{row.location}</span>
                </td>
                <td>{row.supervisor || <span className='text-textSecondary'>None</span>}</td>
                <td>
                  {row.tenure || 'Not entered'}
                  <span className='text-textSecondary block text-xs'>
                    {[row.type, row.hired].filter(Boolean).join(' · ')}
                  </span>
                </td>
                <td>
                  <span className='flex flex-wrap gap-1.5'>
                    <Pill tone={row.status.tone}>{row.status.label}</Pill>
                    {row.flags.map(flag => (
                      <Pill key={flag.label} tone={flag.tone}>
                        {flag.label}
                      </Pill>
                    ))}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </TableBox>
        <div className='text-textSecondary flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3 text-sm'>
          <span>
            {found.length
              ? `Showing ${Math.min(shown, found.length)} of ${found.length}`
              : 'No one matches. Clear the search or filters.'}
          </span>
          {found.length > shown ? (
            <Button size='sm' variant='outline' onClick={() => setShown(shown + STEP)}>
              Show more
            </Button>
          ) : null}
        </div>
      </Card>
    </div>
  )
}

export const BalancesGrid = ({
  kinds,
  typeId,
  rows
}: {
  kinds: { key: string; label: string }[]
  typeId: string
  rows: { id: string; name: string; detail: string; available: number; booked: number; waiting: number }[]
}) => {
  const router = useRouter()
  const [values, setValues] = useState<Record<string, string>>({})
  const [search, setSearch] = useState('')
  const { pending, send } = useHrAction()
  const typed = Object.values(values).filter(Boolean).length
  const found = rows.filter(row => (row.name + ' ' + row.detail).toLowerCase().includes(search.trim().toLowerCase()))

  return (
    <Card className='overflow-hidden' data-balances>
      <div className='flex flex-wrap items-center gap-3 p-4'>
        <Search value={search} onChange={setSearch} label='Search people' />
        <select
          aria-label='Kind of time off'
          value={typeId}
          onChange={event => router.push('/hr/time-off/balances?type=' + event.target.value)}
          className='border-input bg-card h-[38px] rounded-md border px-3 text-sm'
        >
          {kinds.map(kind => (
            <option key={kind.key} value={kind.key}>
              {kind.label}
            </option>
          ))}
        </select>
        <Button
          type='button'
          disabled={pending || !typed}
          onClick={() =>
            send(
              enterStartingBalances,
              {
                leave_type_id: typeId,
                ...Object.fromEntries(Object.entries(values).map(([id, value]) => ['hours:' + id, value]))
              },
              () => setValues({})
            )
          }
        >
          {pending ? 'Saving…' : typed ? `Add for ${typed}` : 'Add hours'}
        </Button>
      </div>
      <TableBox>
        <thead>
          <tr>
            <th>Employee</th>
            <th className='text-right'>Available</th>
            <th className='text-right'>Booked</th>
            <th className='text-right'>Waiting</th>
            <th className='text-right'>Add hours</th>
          </tr>
        </thead>
        <tbody>
          {found.map(row => (
            <tr key={row.id}>
              <td>
                <Who name={row.name} href={'/hr/people/' + row.id + '?tab=time-off'} detail={row.detail} />
              </td>
              <td className={'text-right font-semibold tabular-nums ' + (row.available < 0 ? 'text-destructive' : '')}>
                {hours(row.available)}
              </td>
              <td className='text-right tabular-nums'>{hours(row.booked)}</td>
              <td className='text-right tabular-nums'>{hours(row.waiting)}</td>
              <td className='text-right'>
                <input
                  type='number'
                  step='0.25'
                  aria-label={`Hours to add for ${row.name}`}
                  value={values[row.id] || ''}
                  onChange={event => setValues(current => ({ ...current, [row.id]: event.target.value }))}
                  className={box + ' w-24'}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </TableBox>
    </Card>
  )
}

const FLAGS: Record<string, { label: string; tone: string }> = {
  no_pay: { label: 'No pay on file', tone: 'red' },
  new_hire: { label: 'New hire', tone: 'blue' },
  leaving: { label: 'Leaving', tone: 'amber' },
  pay_change: { label: 'Pay changed', tone: 'violet' },
  on_leave: { label: 'On leave', tone: 'amber' }
}

type Line = PayrollLine & { id: string; personnel_id: string; flags: string[] }

export const PayrollGrid = ({
  runId,
  lines,
  frequency,
  editable
}: {
  runId: string
  lines: Line[]
  frequency: string
  editable: boolean
}) => {
  const [values, setValues] = useState<Record<string, string>>({})
  const [search, setSearch] = useState('')
  const [flagged, setFlagged] = useState(false)
  const { pending, send } = useHrAction()
  const typed = Object.keys(values).length

  const value = (line: Line, field: 'regular' | 'overtime' | 'holiday') =>
    values[`${field}:${line.id}`] ?? hours(line[`${field}_hours`])

  const live = (line: Line): Line => ({
    ...line,
    regular_hours: Number(value(line, 'regular')) || 0,
    overtime_hours: Number(value(line, 'overtime')) || 0,
    holiday_hours: Number(value(line, 'holiday')) || 0
  })

  const found = lines.filter(
    line =>
      (!flagged || line.flags.length) &&
      (line.employee_name + ' ' + (line.employee_number || '')).toLowerCase().includes(search.trim().toLowerCase())
  )

  const total = lines.reduce((sum, line) => sum + estimatedGross(live(line), frequency), 0)

  const cell = (line: Line, field: 'regular' | 'overtime' | 'holiday', label: string) =>
    editable ? (
      <input
        type='number'
        min='0'
        step='0.25'
        aria-label={`${label} hours for ${line.employee_name}`}
        value={value(line, field)}
        onChange={event => setValues(current => ({ ...current, [`${field}:${line.id}`]: event.target.value }))}
        className={box + ' w-20'}
      />
    ) : (
      hours(line[`${field}_hours`])
    )

  return (
    <Card className='overflow-hidden' data-payroll-grid>
      <div className='flex flex-wrap items-center gap-3 p-4'>
        <Search value={search} onChange={setSearch} label='Search people' />
        <label className='flex items-center gap-2 text-sm'>
          <input
            type='checkbox'
            checked={flagged}
            onChange={event => setFlagged(event.target.checked)}
            className='accent-primary h-4 w-4'
          />
          Only people to check
        </label>
        {editable ? (
          <Button
            type='button'
            disabled={pending || !typed}
            onClick={() => send(savePayrollHours, { id: runId, ...values }, () => setValues({}))}
          >
            {pending ? 'Saving…' : typed ? 'Save hours' : 'Hours saved'}
          </Button>
        ) : null}
      </div>
      <TableBox>
        <thead>
          <tr>
            <th>Employee</th>
            <th className='text-right'>Rate</th>
            <th className='text-right'>Regular</th>
            <th className='text-right'>Overtime</th>
            <th className='text-right'>Holiday</th>
            <th>Time off</th>
            <th className='text-right'>Deductions</th>
            <th className='text-right'>Est. gross</th>
          </tr>
        </thead>
        <tbody>
          {found.map(line => (
            <tr key={line.id}>
              <td className='min-w-48'>
                <Link
                  href={'/hr/people/' + line.personnel_id + '?tab=pay'}
                  className='hover:text-primary font-medium hover:underline'
                >
                  {line.employee_name}
                </Link>
                <span className='mt-1 flex flex-wrap items-center gap-1.5'>
                  {line.employee_number ? (
                    <span className='text-textSecondary text-xs'>#{line.employee_number}</span>
                  ) : null}
                  {line.flags.map(flag => (
                    <Pill key={flag} tone={FLAGS[flag]?.tone}>
                      {FLAGS[flag]?.label || flag}
                    </Pill>
                  ))}
                </span>
              </td>
              <td className='whitespace-nowrap text-right tabular-nums'>
                {line.rate ? money(line.rate, line.pay_type === 'hourly') : 'None'}
                <span className='text-textSecondary block text-xs'>
                  {line.pay_type === 'salary' ? 'a year' : line.rate ? 'an hour' : ''}
                </span>
              </td>
              <td className='text-right tabular-nums'>{cell(line, 'regular', 'Regular')}</td>
              <td className='text-right tabular-nums'>{cell(line, 'overtime', 'Overtime')}</td>
              <td className='text-right tabular-nums'>{cell(line, 'holiday', 'Holiday')}</td>
              <td className='whitespace-nowrap'>
                {line.leave.length ? (
                  line.leave.map(item => `${item.name} ${hours(item.hours)}`).join(', ')
                ) : (
                  <span className='text-textSecondary'>None</span>
                )}
              </td>
              <td className='text-right tabular-nums'>
                {money(line.deductions.reduce((sum, item) => sum + Number(item.amount), 0))}
              </td>
              <td className='text-right font-semibold tabular-nums'>{money(estimatedGross(live(line), frequency))}</td>
            </tr>
          ))}
        </tbody>
      </TableBox>
      <div className='flex flex-wrap items-center justify-between gap-2 border-t px-5 py-4 text-sm'>
        <span className='text-textSecondary'>
          {found.length} of {lines.length} people. The estimate is before taxes, for checking only.
        </span>
        <span className='font-semibold' data-payroll-total>
          Estimated gross {money(total)}
        </span>
      </div>
    </Card>
  )
}
