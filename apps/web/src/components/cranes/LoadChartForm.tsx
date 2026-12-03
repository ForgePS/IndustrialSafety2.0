'use client'

import { useMemo, useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { saveLoadChart, setLoadChartArchived } from '@/app/(back)/cranes/chartActions'
import type { LoadChartValues } from '@/app/(back)/cranes/chartActions'
import { chartDeductionProblems, chartProblems, formatLb } from '@/lib/forgeCraneRules'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

export type LoadChartRow = { key: number; radius_ft: string; capacity_lb: string }

export type LoadChartDeductionRow = { key: number; label: string; weight_lb: string }

let nextKey = 1000

/**
 * Port slice 20 follow-up: add or change a crane's load chart: the configuration it is for and its radius → rated
 * capacity points. The problems list updates as you type (chartProblems); the database checks the same on save.
 */
const LoadChartForm = ({
  craneId,
  chartId,
  crane,
  initial,
  initialRows,
  initialDeductions = [],
  interpolation = false
}: {
  craneId: string
  chartId: string | null
  crane: { rated_capacity_lb: number; max_radius_ft: number | null }
  initial: Required<LoadChartValues>
  initialRows: LoadChartRow[]
  initialDeductions?: LoadChartDeductionRow[]
  interpolation?: boolean
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState<Required<LoadChartValues>>(initial)
  const [rows, setRows] = useState<LoadChartRow[]>(initialRows)
  const [cuts, setCuts] = useState<LoadChartDeductionRow[]>(initialDeductions)
  const setCut = (key: number, patch: Partial<LoadChartDeductionRow>) => setCuts(current => current.map(row => (row.key === key ? { ...row, ...patch } : row)))
  const cutTotal = cuts.reduce((total, row) => total + (Number(row.weight_lb) || 0), 0)
  const set = (key: keyof LoadChartValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))
  const setRow = (key: number, patch: Partial<LoadChartRow>) => setRows(current => current.map(row => (row.key === key ? { ...row, ...patch } : row)))

  const problems = useMemo(
    () => [...chartProblems(values.name, rows, crane), ...chartDeductionProblems(cuts.filter(row => row.label.trim() || row.weight_lb.trim()))],
    [values.name, rows, crane, cuts]
  )

  const save = () => {
    if (problems.length) return void toast('error', problems[0])
    startTransition(async () => {
      const result = await saveLoadChart(
        craneId,
        chartId,
        values,
        rows.map(row => ({ radius_ft: row.radius_ft, capacity_lb: row.capacity_lb })),
        cuts.map(row => ({ label: row.label, weight_lb: row.weight_lb }))
      )

      if (result.error) return void toast('error', result.error)
      toast('success', result.message || 'Saved.')
      router.push('/cranes/' + craneId)
      router.refresh()
    })
  }

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-load-chart-form={chartId ? 'edit' : 'new'}
      noValidate
      onSubmit={event => {
        event.preventDefault()
        save()
      }}
    >
      <fieldset disabled={pending} className='flex flex-col gap-4'>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Configuration
          <input name='name' maxLength={200} value={values.name} onChange={set('name')} placeholder='For example: main boom 110 ft, full counterweight, outriggers fully extended' className={field} />
        </label>
        <div className='grid gap-4 md:grid-cols-3'>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Boom length (ft)
            <input type='number' name='boom_length_ft' min={0} step='any' value={values.boom_length_ft} onChange={set('boom_length_ft')} className={field} />
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Counterweight (lb)
            <input type='number' name='counterweight_lb' min={0} step='any' value={values.counterweight_lb} onChange={set('counterweight_lb')} className={field} />
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Outriggers
            <input name='outriggers' maxLength={200} value={values.outriggers} onChange={set('outriggers')} placeholder='Fully extended' className={field} />
          </label>
        </div>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Notes
          <textarea name='notes' rows={2} maxLength={2000} value={values.notes} onChange={set('notes')} placeholder="Manufacturer's chart number and page" className={field} />
        </label>

        <div className='flex flex-col gap-2'>
          <p className='text-sm font-medium'>Rated capacity by radius</p>
          <p className='text-textSecondary text-xs'>
            {interpolation
              ? 'A lift reads the capacity by straight-line interpolation between the listed radii either side of its radius (company setting).'
              : 'A lift reads the capacity at the next listed radius at or beyond its radius.'}{' '}
            The crane is rated {formatLb(crane.rated_capacity_lb)}
            {crane.max_radius_ft ? `, up to ${crane.max_radius_ft} ft` : ''}.
          </p>
          <table className='w-full max-w-md border-collapse text-sm' data-chart-rows>
            <thead>
              <tr className='border-b text-left'>
                <th className='px-2 py-1 font-semibold'>Radius (ft)</th>
                <th className='px-2 py-1 font-semibold'>Capacity (lb)</th>
                <th className='px-2 py-1' />
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={row.key} className='border-b last:border-0' data-chart-row={index}>
                  <td className='px-2 py-1'>
                    <input type='number' aria-label={`Radius ${index + 1}`} name='radius_ft' min={0} step='any' value={row.radius_ft} onChange={event => setRow(row.key, { radius_ft: event.target.value })} className={field} />
                  </td>
                  <td className='px-2 py-1'>
                    <input
                      type='number'
                      aria-label={`Capacity ${index + 1}`}
                      name='capacity_lb'
                      min={0}
                      step='any'
                      value={row.capacity_lb}
                      onChange={event => setRow(row.key, { capacity_lb: event.target.value })}
                      className={field}
                    />
                  </td>
                  <td className='px-2 py-1 text-right'>
                    <Button type='button' variant='ghost' size='sm' onClick={() => setRows(current => current.filter(item => item.key !== row.key))} data-remove-chart-row>
                      Remove
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div>
            <Button type='button' variant='outline' size='sm' onClick={() => setRows(current => [...current, { key: nextKey++, radius_ft: '', capacity_lb: '' }])} data-add-chart-row>
              Add a row
            </Button>
          </div>
        </div>

        <div className='flex flex-col gap-2' data-chart-deductions>
          <p className='text-sm font-medium'>Deductions</p>
          <p className='text-textSecondary text-xs'>
            Weights the manufacturer says to take off the chart in this configuration: a stowed or erected jib, an attachment, the hook block. They are subtracted from every capacity
            read from this chart{cutTotal > 0 ? ` (now ${formatLb(cutTotal)})` : ''}.
          </p>
          {cuts.length ? (
            <table className='w-full max-w-md border-collapse text-sm'>
              <thead>
                <tr className='border-b text-left'>
                  <th className='px-2 py-1 font-semibold'>What</th>
                  <th className='px-2 py-1 font-semibold'>Weight (lb)</th>
                  <th className='px-2 py-1' />
                </tr>
              </thead>
              <tbody>
                {cuts.map((row, index) => (
                  <tr key={row.key} className='border-b last:border-0' data-chart-deduction={index}>
                    <td className='px-2 py-1'>
                      <input aria-label={`Deduction ${index + 1}`} name='deduction_label' maxLength={100} value={row.label} placeholder='Stowed jib' onChange={event => setCut(row.key, { label: event.target.value })} className={field} />
                    </td>
                    <td className='px-2 py-1'>
                      <input
                        type='number'
                        aria-label={`Deduction weight ${index + 1}`}
                        name='deduction_weight_lb'
                        min={0}
                        step='any'
                        value={row.weight_lb}
                        onChange={event => setCut(row.key, { weight_lb: event.target.value })}
                        className={field}
                      />
                    </td>
                    <td className='px-2 py-1 text-right'>
                      <Button type='button' variant='ghost' size='sm' onClick={() => setCuts(current => current.filter(item => item.key !== row.key))} data-remove-chart-deduction>
                        Remove
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          <div>
            <Button type='button' variant='outline' size='sm' onClick={() => setCuts(current => [...current, { key: nextKey++, label: '', weight_lb: '' }])} data-add-chart-deduction>
              Add a deduction
            </Button>
          </div>
        </div>

        {problems.length ? (
          <ul className='text-error list-disc pl-5 text-sm' data-chart-problems>
            {problems.map(problem => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        ) : null}

        <div className='flex gap-2'>
          <Button type='submit' data-chart-save>
            {pending ? 'Saving...' : chartId ? 'Save chart' : 'Add chart'}
          </Button>
          <Button type='button' variant='outline' onClick={() => router.back()}>
            Cancel
          </Button>
        </div>
      </fieldset>
    </form>
  )
}

/** Archive or restore a load chart from the crane page. */
export const LoadChartArchiveButton = ({ chartId, archived }: { chartId: string; archived: boolean }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  return (
    <Button
      type='button'
      size='sm'
      variant='outline'
      disabled={pending}
      data-chart-archive={archived ? 'restore' : 'archive'}
      onClick={() =>
        startTransition(async () => {
          const result = await setLoadChartArchived(chartId, !archived)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.refresh()
        })
      }
    >
      {archived ? 'Restore' : 'Archive'}
    </Button>
  )
}

export default LoadChartForm
