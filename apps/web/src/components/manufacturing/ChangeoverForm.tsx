'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { recordChangeover } from '@/app/(back)/manufacturing/actions'
import type { ChangeoverValues } from '@/app/(back)/manufacturing/shared'
import { field } from '@/components/manufacturing/MfgActionButtons'
import { changeoverProblems, ENERGY_CONTROL_LABELS } from '@/lib/forgeManufacturingRules'

/**
 * Port slice 25: a product changeover on a line. When a machine on the line has a LOTO procedure, the changeover
 * records the procedure used (only the line's machines' procedures are offered) or the minor servicing exception with
 * the alternative protection (1910.147(a)(2)(ii)). Guards back and tools removed are required before the restart.
 */
const ChangeoverForm = ({
  lineId,
  today,
  procedures,
  onHold,
  doneHref,
  submit
}: {
  lineId: string
  today: string
  procedures: { id: string; label: string }[]
  onHold: string | null

  /** Where to go after saving ({id} is the changeover); defaults to the line. */
  doneHref?: string

  /** Field slice F8a: the Field app sends through its own connection check; same server action. */
  submit?: (values: ChangeoverValues) => Promise<{ error?: string; message?: string; id?: string; result?: string }>
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const lineHasLoto = procedures.length > 0

  const [values, setValues] = useState({
    changed_on: today,
    from_product: '',
    to_product: '',
    energy_control: lineHasLoto ? 'loto' : '',
    loto_procedure_id: procedures.length === 1 ? procedures[0].id : '',
    alternative_protection: '',
    guards_restored: false,
    tools_removed: false,
    first_piece_ok: false,
    notes: ''
  })

  const set = (key: keyof typeof values) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))
  const check = (key: 'guards_restored' | 'tools_removed' | 'first_piece_ok') => (event: { target: { checked: boolean } }) => setValues(current => ({ ...current, [key]: event.target.checked }))
  const problems = changeoverProblems({ ...values, lineHasLoto, lineOnHold: Boolean(onHold) })

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-changeover-form
      onSubmit={event => {
        event.preventDefault()
        if (problems.length) return void toast('error', problems[0])
        startTransition(async () => {
          const result = submit ? await submit(values) : await recordChangeover(lineId, values)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Recorded.')
          router.push(doneHref ? doneHref.replace('{id}', result.id || '') : '/manufacturing/lines/' + lineId)
          router.refresh()
        })
      }}
    >
      {onHold ? (
        <p className='border-error text-error rounded-md border p-3 text-sm' data-changeover-hold>
          The line is on safety hold: {onHold}
        </p>
      ) : null}
      <div className='grid gap-4 md:grid-cols-3'>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Date
          <input name='changed_on' type='date' max={today} value={values.changed_on} onChange={set('changed_on')} className={field} />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          From product
          <input name='from_product' value={values.from_product} maxLength={200} onChange={set('from_product')} className={field} />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          To product
          <input name='to_product' value={values.to_product} maxLength={200} onChange={set('to_product')} className={field} />
        </label>
      </div>

      <fieldset className='flex flex-col gap-2 rounded-md border p-4'>
        <legend className='px-1 text-sm font-semibold'>How hazardous energy was controlled</legend>
        {Object.entries(ENERGY_CONTROL_LABELS).map(([value, label]) => (
          <label key={value} className='flex items-center gap-2 text-sm'>
            <input type='radio' name='energy_control' value={value} checked={values.energy_control === value} onChange={set('energy_control')} />
            {label}
          </label>
        ))}
        {lineHasLoto ? (
          <p className='text-textSecondary text-xs'>Machines on this line have LOTO procedures, so lockout or the minor servicing exception must be recorded.</p>
        ) : (
          <p className='text-textSecondary text-xs'>No machine on this line has a LOTO procedure.</p>
        )}
        {values.energy_control === 'loto' && lineHasLoto ? (
          <label className='flex flex-col gap-1 text-sm font-medium'>
            LOTO procedure used
            <select name='loto_procedure_id' value={values.loto_procedure_id} onChange={set('loto_procedure_id')} className={field}>
              <option value=''>Choose</option>
              {procedures.map(item => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {values.energy_control === 'minor_servicing' ? (
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Alternative protection used
            <textarea
              name='alternative_protection'
              rows={2}
              value={values.alternative_protection}
              maxLength={1000}
              onChange={set('alternative_protection')}
              placeholder='For example: tooling changed with the machine in setup mode, two-hand control and the guard interlocked'
              className={field}
            />
          </label>
        ) : null}
      </fieldset>

      <fieldset className='flex flex-col gap-2 rounded-md border p-4'>
        <legend className='px-1 text-sm font-semibold'>Before the restart</legend>
        <label className='flex items-center gap-2 text-sm'>
          <input type='checkbox' name='guards_restored' checked={values.guards_restored} onChange={check('guards_restored')} />
          All guards back in place
        </label>
        <label className='flex items-center gap-2 text-sm'>
          <input type='checkbox' name='tools_removed' checked={values.tools_removed} onChange={check('tools_removed')} />
          Tools and changeover parts removed
        </label>
        <label className='flex items-center gap-2 text-sm'>
          <input type='checkbox' name='first_piece_ok' checked={values.first_piece_ok} onChange={check('first_piece_ok')} />
          First piece checked and accepted
        </label>
      </fieldset>

      <label className='flex flex-col gap-1 text-sm font-medium'>
        Notes
        <textarea name='notes' rows={2} value={values.notes} maxLength={4000} onChange={set('notes')} className={field} />
      </label>

      {problems.length ? (
        <ul className='text-warning list-disc pl-5 text-sm' data-changeover-problems={problems.length}>
          {problems.map(problem => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      ) : null}

      <div>
        <Button type='submit' disabled={pending || Boolean(onHold)} data-changeover-save>
          {pending ? 'Saving...' : 'Record changeover'}
        </Button>
      </div>
    </form>
  )
}

export default ChangeoverForm
