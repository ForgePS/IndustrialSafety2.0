'use client'

import { useState, useTransition } from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { saveLine } from '@/app/(back)/manufacturing/actions'
import { field } from '@/components/manufacturing/MfgActionButtons'
import { LINE_TYPE_LABELS } from '@/lib/forgeManufacturingRules'

export type LineFormValues = {
  location_id: string
  department_id: string
  name: string
  line_type: string
  shifts: string
  products: string
  supervisor_user_id: string
  notes: string
  idle: boolean
  machines: { asset_id: string; station: string }[]
  course_ids: string[]
  jsa_ids: string[]
}

export type AssetChoice = { id: string; asset_number: string; name: string; location_id: string | null }
export type LotoChoice = { id: string; procedure_number: string; title: string; status: string; asset_id: string }

/**
 * Port slice 25: add or edit a production line: where it is, its machines in order with their stations (each machine's
 * LOTO procedures shown read-only, and its machine safety profile when it has one), the training the crew needs and the
 * JSAs for the line.
 */
const LineForm = ({
  lineId,
  initial,
  locations,
  departments,
  members,
  assets,
  loto,
  profiles,
  courses,
  jsas
}: {
  lineId?: string
  initial: LineFormValues
  locations: { id: string; name: string }[]
  departments: { id: string; name: string; location_id: string | null }[]
  members: { id: string; name: string }[]
  assets: AssetChoice[]
  loto: LotoChoice[]
  profiles: Record<string, string>
  courses: { id: string; title: string; course_code: string | null }[]
  jsas: { id: string; jsa_number: string; title: string; location_id: string | null }[]
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState(initial)
  const [adding, setAdding] = useState('')
  const set = (key: keyof LineFormValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))
  const assetById = new Map(assets.map(asset => [asset.id, asset]))
  const available = assets.filter(asset => (!asset.location_id || asset.location_id === values.location_id) && !values.machines.some(item => item.asset_id === asset.id))
  const departmentsHere = departments.filter(item => !item.location_id || item.location_id === values.location_id)
  const jsasHere = jsas.filter(item => !item.location_id || item.location_id === values.location_id || values.jsa_ids.includes(item.id))

  const move = (index: number, by: number) =>
    setValues(current => {
      const machines = [...current.machines]
      const [item] = machines.splice(index, 1)

      machines.splice(Math.max(0, Math.min(machines.length, index + by)), 0, item)

      return { ...current, machines }
    })

  const toggle = (key: 'course_ids' | 'jsa_ids', id: string) =>
    setValues(current => ({ ...current, [key]: current[key].includes(id) ? current[key].filter(item => item !== id) : [...current[key], id] }))

  return (
    <form
      className='flex max-w-4xl flex-col gap-4'
      data-line-form={lineId ? 'edit' : 'new'}
      onSubmit={event => {
        event.preventDefault()
        if (!values.location_id) return void toast('error', 'Choose the location.')
        if (!values.name.trim()) return void toast('error', 'Name the line.')
        startTransition(async () => {
          const result = await saveLine(lineId || null, values)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.push('/manufacturing/lines/' + (result.id || lineId))
          router.refresh()
        })
      }}
    >
      <div className='grid gap-4 md:grid-cols-3'>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Location
          <select
            name='location_id'
            value={values.location_id}
            onChange={event => setValues(current => ({ ...current, location_id: event.target.value, department_id: '', machines: current.machines.filter(item => !assetById.get(item.asset_id)?.location_id || assetById.get(item.asset_id)?.location_id === event.target.value) }))}
            className={field}
          >
            <option value=''>Choose</option>
            {locations.map(location => (
              <option key={location.id} value={location.id}>
                {location.name}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Department
          <select name='department_id' value={values.department_id} onChange={set('department_id')} className={field}>
            <option value=''>None</option>
            {departmentsHere.map(item => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Name
          <input name='name' value={values.name} maxLength={120} onChange={set('name')} placeholder='Line 3 press cell' className={field} />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Kind of line
          <select name='line_type' value={values.line_type} onChange={set('line_type')} className={field}>
            {Object.entries(LINE_TYPE_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Shifts per day
          <select name='shifts' value={values.shifts} onChange={set('shifts')} className={field}>
            {['1', '2', '3', '4'].map(value => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Supervisor
          <select name='supervisor_user_id' value={values.supervisor_user_id} onChange={set('supervisor_user_id')} className={field}>
            <option value=''>None</option>
            {members.map(member => (
              <option key={member.id} value={member.id}>
                {member.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className='flex flex-col gap-1 text-sm font-medium'>
        Products made on the line
        <textarea name='products' rows={2} value={values.products} maxLength={1000} onChange={set('products')} className={field} />
      </label>

      <fieldset className='flex flex-col gap-3 rounded-md border p-4' data-line-machines={values.machines.length}>
        <legend className='px-1 text-sm font-semibold'>Machines, in line order</legend>
        <p className='text-textSecondary text-xs'>Machines come from Assets. Their LOTO procedures are listed here; changeovers on the line must record lockout or the minor servicing exception.</p>
        {values.machines.length ? (
          <ol className='flex flex-col gap-2'>
            {values.machines.map((machine, index) => {
              const asset = assetById.get(machine.asset_id)
              const procedures = loto.filter(item => item.asset_id === machine.asset_id)

              return (
                <li key={machine.asset_id} className='flex flex-col gap-2 rounded-md border p-3' data-line-machine={asset?.asset_number || machine.asset_id}>
                  <div className='flex flex-wrap items-end gap-3'>
                    <span className='min-w-48 flex-1 text-sm font-medium'>
                      {index + 1}. {asset ? `${asset.asset_number} ${asset.name}` : 'Machine'}
                    </span>
                    <label className='flex flex-col gap-1 text-xs font-medium'>
                      Station
                      <input
                        name={`machine_${index}_station`}
                        value={machine.station}
                        maxLength={120}
                        onChange={event => setValues(current => ({ ...current, machines: current.machines.map((item, at) => (at === index ? { ...item, station: event.target.value } : item)) }))}
                        className={field}
                      />
                    </label>
                    <span className='flex gap-1'>
                      <Button type='button' size='sm' variant='outline' disabled={index === 0} onClick={() => move(index, -1)} aria-label='Move up'>
                        Up
                      </Button>
                      <Button type='button' size='sm' variant='outline' disabled={index === values.machines.length - 1} onClick={() => move(index, 1)} aria-label='Move down'>
                        Down
                      </Button>
                      <Button type='button' size='sm' variant='outline' onClick={() => setValues(current => ({ ...current, machines: current.machines.filter((_, at) => at !== index) }))} data-remove-machine={index}>
                        Remove
                      </Button>
                    </span>
                  </div>
                  <div className='text-textSecondary flex flex-wrap gap-x-4 gap-y-1 text-xs' data-machine-loto={procedures.length}>
                    {procedures.length ? (
                      procedures.map(item => (
                        <Link key={item.id} href={'/loto/' + item.id} target='_blank' className='text-primary hover:underline'>
                          {item.procedure_number} {item.title} ({item.status})
                        </Link>
                      ))
                    ) : (
                      <span>No LOTO procedure for this machine.</span>
                    )}
                    {profiles[machine.asset_id] ? (
                      <Link href={'/machines/' + profiles[machine.asset_id]} target='_blank' className='text-primary hover:underline' data-machine-profile>
                        Machine safety profile
                      </Link>
                    ) : null}
                  </div>
                </li>
              )
            })}
          </ol>
        ) : (
          <p className='text-textSecondary text-sm'>No machines yet.</p>
        )}
        <div className='flex flex-wrap items-end gap-2'>
          <label className='flex min-w-64 flex-1 flex-col gap-1 text-sm font-medium'>
            Add a machine
            <select name='add_machine' value={adding} onChange={event => setAdding(event.target.value)} className={field} disabled={!values.location_id}>
              <option value=''>{values.location_id ? 'Choose a machine at this location' : 'Choose the location first'}</option>
              {available.map(asset => (
                <option key={asset.id} value={asset.id}>
                  {asset.asset_number} {asset.name}
                </option>
              ))}
            </select>
          </label>
          <Button
            type='button'
            size='sm'
            variant='outline'
            disabled={!adding}
            data-add-machine
            onClick={() => {
              setValues(current => ({ ...current, machines: [...current.machines, { asset_id: adding, station: '' }] }))
              setAdding('')
            }}
          >
            Add machine
          </Button>
        </div>
      </fieldset>

      <div className='grid gap-4 md:grid-cols-2'>
        <fieldset className='flex max-h-72 flex-col gap-2 overflow-auto rounded-md border p-4' data-line-courses={values.course_ids.length}>
          <legend className='px-1 text-sm font-semibold'>Training the crew needs</legend>
          {courses.length ? (
            courses.map(course => (
              <label key={course.id} className='flex items-center gap-2 text-sm'>
                <input type='checkbox' name='course_ids' value={course.id} checked={values.course_ids.includes(course.id)} onChange={() => toggle('course_ids', course.id)} />
                {course.course_code ? `${course.course_code} ` : ''}
                {course.title}
              </label>
            ))
          ) : (
            <p className='text-textSecondary text-sm'>No training courses yet.</p>
          )}
        </fieldset>
        <fieldset className='flex max-h-72 flex-col gap-2 overflow-auto rounded-md border p-4' data-line-jsas={values.jsa_ids.length}>
          <legend className='px-1 text-sm font-semibold'>Job safety analyses</legend>
          {jsasHere.length ? (
            jsasHere.map(jsa => (
              <label key={jsa.id} className='flex items-center gap-2 text-sm'>
                <input type='checkbox' name='jsa_ids' value={jsa.id} checked={values.jsa_ids.includes(jsa.id)} onChange={() => toggle('jsa_ids', jsa.id)} />
                {jsa.jsa_number} {jsa.title}
              </label>
            ))
          ) : (
            <p className='text-textSecondary text-sm'>No JSAs at this location.</p>
          )}
        </fieldset>
      </div>

      <label className='flex flex-col gap-1 text-sm font-medium'>
        Notes
        <textarea name='notes' rows={3} value={values.notes} maxLength={4000} onChange={set('notes')} className={field} />
      </label>
      {lineId ? (
        <label className='flex items-center gap-2 text-sm'>
          <input type='checkbox' name='idle' checked={values.idle} onChange={event => setValues(current => ({ ...current, idle: event.target.checked }))} />
          Idle (not running; no startup checks needed). A line on safety hold stays on hold.
        </label>
      ) : null}

      <div>
        <Button type='submit' disabled={pending} data-line-save>
          {pending ? 'Saving...' : lineId ? 'Save line' : 'Add line'}
        </Button>
      </div>
    </form>
  )
}

export default LineForm
