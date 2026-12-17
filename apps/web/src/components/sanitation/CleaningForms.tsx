'use client'

import { useEffect, useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import {
  assignCleaning,
  cancelCleaning,
  completeCleaning,
  createTask,
  moveAir,
  requestAir,
  saveChemical,
  saveSchedule,
  startCleaning,
  verifyCleaning
} from '@/app/(back)/sanitation/actions'
import type { AirMove, AirValues, ChemicalValues, ScheduleValues, Signature, TaskValues } from '@/app/(back)/sanitation/actions'
import SignaturePad from '@/components/common/SignaturePad'
import { AIR_CHECKS, airMissing, CHEMICAL_PURPOSES, FREQUENCIES, SEVERITY_LABELS, VERIFICATION_METHODS } from '@/lib/forgeSanitationRules'

import { uploadPhoto } from './FieldForms'
import { field, PhotoStrip } from './SanitationBits'

/** Port slice 30b: forms for the master schedule, sanitation chemicals, cleaning tasks, verification and compressed air. */

type Choice = { id: string; name: string }
type Located = Choice & { location_id: string | null }
type ChemicalChoice = Choice & { food_contact_approved: boolean; concentration: string | null; restricted_area_ids: string[] }

const label = 'flex flex-col gap-1 text-sm font-medium'

export const Check = ({ checked, onChange, children, name }: { checked: boolean; onChange: (value: boolean) => void; children: React.ReactNode; name?: string }) => (
  <label className='flex items-center gap-2 text-sm'>
    <input type='checkbox' name={name} checked={checked} onChange={event => onChange(event.target.checked)} />
    {children}
  </label>
)

/** A local datetime-local value for an ISO instant (in the browser's time zone). */
export const localInput = (iso: string | null | undefined) => {
  if (!iso) return ''
  const date = new Date(iso)

  if (Number.isNaN(date.getTime())) return ''

  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

export const toIso = (local: string) => (local ? new Date(local).toISOString() : '')

/** Typed name or drawn signature, as the inspection runner takes it. */
const SignatureBlock = ({ who, defaultName, onChange }: { who: string; defaultName: string; onChange: (signature: Signature | null) => void }) => {
  const [kind, setKind] = useState<'typed' | 'drawn'>('typed')
  const [name, setName] = useState(defaultName)
  const [drawn, setDrawn] = useState<string | null>(null)

  const emit = (next: { kind?: 'typed' | 'drawn'; name?: string; drawn?: string | null }) => {
    const k = next.kind ?? kind
    const n = (next.name ?? name).trim()
    const d = next.drawn !== undefined ? next.drawn : drawn

    onChange(n && (k === 'typed' || d) ? { kind: k, name: n, value: k === 'drawn' ? d : null } : null)
  }

  // A prefilled name counts as a typed signature until it is changed.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => emit({}), [])

  return (
    <fieldset className='flex flex-col gap-2 rounded-md border p-3'>
      <legend className='px-1 text-sm font-medium'>{who} signature</legend>
      <div className='flex gap-4 text-sm'>
        <label className='flex items-center gap-2'>
          <input type='radio' checked={kind === 'typed'} onChange={() => (setKind('typed'), emit({ kind: 'typed' }))} />
          Type my name
        </label>
        <label className='flex items-center gap-2'>
          <input type='radio' checked={kind === 'drawn'} onChange={() => (setKind('drawn'), emit({ kind: 'drawn' }))} />
          Draw a signature
        </label>
      </div>
      <input
        value={name}
        onChange={event => (setName(event.target.value), emit({ name: event.target.value }))}
        className={field}
        maxLength={200}
        placeholder='Full name'
        data-signature-name
      />
      {kind === 'drawn' ? <SignaturePad onChange={value => (setDrawn(value), emit({ drawn: value }))} label={`${who} signature`} /> : null}
    </fieldset>
  )
}

export const PhotoPicker = ({ url, photos, onChange, label: text, name }: { url: string; photos: string[]; onChange: (photos: string[]) => void; label: string; name: string }) => {
  const [uploading, setUploading] = useState(false)

  return (
    <div className='flex flex-col gap-2'>
      <label className={label}>
        {text}
        <input
          type='file'
          accept='image/*'
          capture='environment'
          name={name}
          disabled={uploading || photos.length >= 10}
          className='text-sm'
          onChange={async event => {
            const file = event.target.files?.[0]

            event.target.value = ''
            if (!file) return
            setUploading(true)

            try {
              onChange([...photos, await uploadPhoto(url, file)])
            } catch (error) {
              toast('error', error instanceof Error ? error.message : 'Unable to upload the photo.')
            } finally {
              setUploading(false)
            }
          }}
        />
      </label>
      {uploading ? <p className='text-textSecondary text-xs'>Uploading…</p> : null}
      <PhotoStrip photos={photos} />
    </div>
  )
}

// ---------------------------------------------------------------------------
// Master schedule
// ---------------------------------------------------------------------------

export const ScheduleForm = ({
  id,
  initial,
  locations,
  zones,
  areas,
  assets,
  procedures,
  people,
  chemicals,
  foodZones
}: {
  id: string | null
  initial: ScheduleValues
  locations: Choice[]
  zones: Located[]
  areas: (Located & { zone_id: string | null })[]
  assets: Located[]
  procedures: Choice[]
  people: Located[]
  chemicals: ChemicalChoice[]
  foodZones: string[]
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState(initial)
  const set = (key: keyof ScheduleValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))
  const flag = (key: keyof ScheduleValues) => (value: boolean) => setValues(current => ({ ...current, [key]: value }))
  const area = areas.find(item => item.id === values.area_id)
  const locationId = area?.location_id || values.location_id
  const zoneId = values.zone_id || area?.zone_id || ''
  const foodContact = values.food_contact || foodZones.includes(zoneId)
  const at = <T extends Located>(rows: T[]) => rows.filter(row => !row.location_id || row.location_id === locationId)

  return (
    <form
      className='flex max-w-4xl flex-col gap-5'
      data-schedule-form
      onSubmit={event => {
        event.preventDefault()
        if (!locationId) return void toast('error', 'Choose the location.')
        if (!values.title.trim()) return void toast('error', 'Say what is cleaned in a title.')
        startTransition(async () => {
          const result = await saveSchedule(id, { ...values, location_id: locationId, next_due_at: toIso(values.next_due_at) })

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.push('/sanitation/schedule')
          router.refresh()
        })
      }}
    >
      <div className='grid gap-4 md:grid-cols-2'>
        <label className={label}>
          Location
          <select
            name='location_id'
            value={locationId}
            disabled={Boolean(id)}
            onChange={event => setValues(current => ({ ...current, location_id: event.target.value, area_id: '', zone_id: '', asset_id: '', chemical_ids: current.chemical_ids }))}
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
        <label className={label}>
          What is cleaned
          <input name='title' value={values.title} onChange={set('title')} className={field} maxLength={300} required placeholder='For example "Leg boot pit" or "Packing line 2"' />
        </label>
        <label className={label}>
          Area
          <select name='area_id' value={values.area_id} onChange={set('area_id')} className={field}>
            <option value=''>No particular area</option>
            {at(areas).map(item => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Zone
          <select name='zone_id' value={zoneId} onChange={set('zone_id')} className={field}>
            <option value=''>No zone</option>
            {at(zones).map(item => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Equipment
          <select name='asset_id' value={values.asset_id} onChange={set('asset_id')} className={field}>
            <option value=''>None</option>
            {at(assets).map(item => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          How often
          <select name='frequency' value={values.frequency} onChange={set('frequency')} className={field}>
            {Object.entries(FREQUENCIES).map(([key, text]) => (
              <option key={key} value={key}>
                {text}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Next due
          <input name='next_due_at' type='datetime-local' value={values.next_due_at} onChange={set('next_due_at')} className={field} />
        </label>
        <label className={label}>
          Assigned to
          <select name='assigned_personnel_id' value={values.assigned_personnel_id} onChange={set('assigned_personnel_id')} className={field}>
            <option value=''>Anyone</option>
            {people.map(person => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Cleaning method
          <input name='cleaning_method' value={values.cleaning_method} onChange={set('cleaning_method')} className={field} maxLength={200} placeholder='Dry clean, vacuum, foam and rinse…' />
        </label>
        <label className={label}>
          Estimated minutes
          <input name='estimated_minutes' inputMode='numeric' value={values.estimated_minutes} onChange={set('estimated_minutes')} className={field} />
        </label>
      </div>
      <label className={label}>
        Procedure
        <textarea name='procedure' value={values.procedure} onChange={set('procedure')} className={field} rows={5} maxLength={8000} />
      </label>
      <fieldset className='flex flex-col gap-2 rounded-md border p-3'>
        <legend className='px-1 text-sm font-medium'>Safety</legend>
        <div className='grid gap-2 md:grid-cols-3'>
          <Check checked={values.requires_shutdown} onChange={flag('requires_shutdown')} name='requires_shutdown'>
            Equipment shut down
          </Check>
          <Check checked={values.requires_loto} onChange={flag('requires_loto')} name='requires_loto'>
            Lockout required
          </Check>
          <Check checked={values.confined_space} onChange={flag('confined_space')} name='confined_space'>
            Confined space entry
          </Check>
          <Check checked={values.dust_hazard} onChange={flag('dust_hazard')} name='dust_hazard'>
            Combustible dust hazard
          </Check>
          <Check checked={values.allergen_concern} onChange={flag('allergen_concern')} name='allergen_concern'>
            Allergen changeover
          </Check>
          <Check checked={foodContact} onChange={flag('food_contact')} name='food_contact'>
            Food-contact surface{foodZones.includes(zoneId) ? ' (zone)' : ''}
          </Check>
        </div>
        {values.requires_loto ? (
          <label className={label}>
            LOTO procedure
            <select name='loto_procedure_id' value={values.loto_procedure_id} onChange={set('loto_procedure_id')} className={field}>
              <option value=''>Not named</option>
              {procedures.map(item => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <div className='grid gap-4 md:grid-cols-2'>
          <label className={label}>
            PPE (comma separated)
            <input name='ppe' value={values.ppe} onChange={set('ppe')} className={field} placeholder='Respirator, safety glasses, gloves' />
          </label>
          <label className={label}>
            Tools (comma separated)
            <input name='tools' value={values.tools} onChange={set('tools')} className={field} placeholder='Vacuum, brushes' />
          </label>
        </div>
      </fieldset>
      <fieldset className='flex flex-col gap-2 rounded-md border p-3' data-schedule-chemicals>
        <legend className='px-1 text-sm font-medium'>Chemicals</legend>
        {chemicals.length ? (
          <div className='grid gap-2 md:grid-cols-2'>
            {chemicals.map(chemical => {
              const blocked = (foodContact && !chemical.food_contact_approved) || (values.area_id && chemical.restricted_area_ids.includes(values.area_id))

              return (
                <Check
                  key={chemical.id}
                  checked={values.chemical_ids.includes(chemical.id)}
                  onChange={on =>
                    setValues(current => ({ ...current, chemical_ids: on ? [...current.chemical_ids, chemical.id] : current.chemical_ids.filter(item => item !== chemical.id) }))
                  }
                >
                  <span className={blocked ? 'text-destructive' : ''}>
                    {chemical.name}
                    {chemical.food_contact_approved ? ' · food-contact approved' : ''}
                    {blocked ? ' · not allowed here' : ''}
                  </span>
                </Check>
              )
            })}
          </div>
        ) : (
          <p className='text-textSecondary text-sm'>No chemicals are on the sanitation list yet.</p>
        )}
      </fieldset>
      <fieldset className='flex flex-col gap-2 rounded-md border p-3'>
        <legend className='px-1 text-sm font-medium'>Verification</legend>
        <Check checked={values.verification_required} onChange={flag('verification_required')} name='verification_required'>
          Someone verifies the cleaning
        </Check>
        {values.verification_required ? (
          <label className={label}>
            Method
            <select name='verification_method' value={values.verification_method} onChange={set('verification_method')} className={field}>
              {Object.entries(VERIFICATION_METHODS).map(([key, text]) => (
                <option key={key} value={key}>
                  {text}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </fieldset>
      <label className={label + ' max-w-xs'}>
        Status
        <select name='status' value={values.status} onChange={set('status')} className={field}>
          <option value='active'>Active</option>
          <option value='paused'>Paused (no new tasks)</option>
        </select>
      </label>
      <div>
        <Button type='submit' disabled={pending} data-save-schedule>
          {pending ? 'Saving…' : id ? 'Save' : 'Add to the schedule'}
        </Button>
      </div>
    </form>
  )
}

export const scheduleInput = localInput

// ---------------------------------------------------------------------------
// Sanitation chemicals
// ---------------------------------------------------------------------------

export const ChemicalForm = ({
  id,
  initial,
  catalog,
  areas,
  productName
}: {
  id: string | null
  initial: ChemicalValues
  catalog: Choice[]
  areas: Choice[]
  productName?: string
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState(initial)
  const set = (key: keyof ChemicalValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-chemical-form
      onSubmit={event => {
        event.preventDefault()
        startTransition(async () => {
          const result = await saveChemical(id, values)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          if (id) router.push('/sanitation/chemicals')
          else setValues(initial)
          router.refresh()
        })
      }}
    >
      <div className='grid gap-4 md:grid-cols-2'>
        {id ? (
          <p className='text-sm font-medium'>{productName}</p>
        ) : (
          <label className={label}>
            Chemical (from Chemical Safety)
            <select name='chemical_id' value={values.chemical_id} onChange={set('chemical_id')} className={field} required>
              <option value=''>Choose an approved chemical</option>
              {catalog.map(item => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className={label}>
          Purpose
          <select name='purpose' value={values.purpose} onChange={set('purpose')} className={field}>
            {Object.entries(CHEMICAL_PURPOSES).map(([key, text]) => (
              <option key={key} value={key}>
                {text}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Concentration
          <input name='concentration' value={values.concentration} onChange={set('concentration')} className={field} maxLength={120} placeholder='For example "200 ppm"' />
        </label>
        <label className={label}>
          Contact time
          <input name='contact_time' value={values.contact_time} onChange={set('contact_time')} className={field} maxLength={120} placeholder='For example "60 seconds"' />
        </label>
        <label className={label}>
          How it is applied
          <input name='application_method' value={values.application_method} onChange={set('application_method')} className={field} maxLength={200} />
        </label>
        <div className='flex items-end pb-2'>
          <Check checked={values.food_contact_approved} onChange={value => setValues(current => ({ ...current, food_contact_approved: value }))} name='food_contact_approved'>
            Approved for food-contact surfaces
          </Check>
        </div>
      </div>
      {areas.length ? (
        <label className={label}>
          Keep out of these areas
          <select
            multiple
            name='restricted_area_ids'
            value={values.restricted_area_ids}
            onChange={event => setValues(current => ({ ...current, restricted_area_ids: [...event.target.selectedOptions].map(option => option.value) }))}
            className={field + ' h-28'}
          >
            {areas.map(item => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <label className={label}>
        Notes
        <textarea name='notes' value={values.notes} onChange={set('notes')} className={field} rows={2} maxLength={2000} />
      </label>
      <div>
        <Button type='submit' disabled={pending} data-save-chemical>
          {pending ? 'Saving…' : id ? 'Save' : 'Add for sanitation use'}
        </Button>
      </div>
    </form>
  )
}

// ---------------------------------------------------------------------------
// Cleaning tasks
// ---------------------------------------------------------------------------

export const NewTaskForm = ({ initial, locations, areas, people }: { initial: TaskValues; locations: Choice[]; areas: Located[]; people: Located[] }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState(initial)
  const set = (key: keyof TaskValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-new-task
      onSubmit={event => {
        event.preventDefault()
        startTransition(async () => {
          const result = await createTask({ ...values, due_at: toIso(values.due_at) })

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Created.')
          router.push('/sanitation/tasks/' + result.id)
          router.refresh()
        })
      }}
    >
      <div className='grid gap-4 md:grid-cols-2'>
        <label className={label}>
          Location
          <select name='location_id' value={values.location_id} onChange={event => setValues(current => ({ ...current, location_id: event.target.value, area_id: '' }))} className={field}>
            <option value=''>Choose</option>
            {locations.map(location => (
              <option key={location.id} value={location.id}>
                {location.name}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Area
          <select name='area_id' value={values.area_id} onChange={set('area_id')} className={field}>
            <option value=''>No particular area</option>
            {areas
              .filter(area => area.location_id === values.location_id)
              .map(area => (
                <option key={area.id} value={area.id}>
                  {area.name}
                </option>
              ))}
          </select>
        </label>
        <label className={label}>
          What is cleaned
          <input name='title' value={values.title} onChange={set('title')} className={field} maxLength={300} required />
        </label>
        <label className={label}>
          Due
          <input name='due_at' type='datetime-local' value={values.due_at} onChange={set('due_at')} className={field} />
        </label>
        <label className={label}>
          Assigned to
          <select name='assigned_personnel_id' value={values.assigned_personnel_id} onChange={set('assigned_personnel_id')} className={field}>
            <option value=''>Anyone</option>
            {people.map(person => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Verification
          <select
            name='verification_method'
            value={values.verification_required ? values.verification_method : ''}
            onChange={event =>
              setValues(current => ({ ...current, verification_required: Boolean(event.target.value), verification_method: event.target.value || current.verification_method }))
            }
            className={field}
          >
            <option value=''>None needed</option>
            {Object.entries(VERIFICATION_METHODS).map(([key, text]) => (
              <option key={key} value={key}>
                {text}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className={label}>
        Procedure
        <textarea name='procedure' value={values.procedure} onChange={set('procedure')} className={field} rows={3} maxLength={8000} />
      </label>
      <div className='flex flex-wrap gap-4'>
        <Check checked={values.requires_loto} onChange={value => setValues(current => ({ ...current, requires_loto: value }))} name='requires_loto'>
          Lockout required
        </Check>
        <Check checked={values.food_contact} onChange={value => setValues(current => ({ ...current, food_contact: value }))} name='food_contact'>
          Food-contact surface
        </Check>
      </div>
      <div>
        <Button type='submit' disabled={pending}>
          {pending ? 'Creating…' : 'Create task'}
        </Button>
      </div>
    </form>
  )
}

/** Start, complete, verify, reassign and cancel one cleaning task, as the person's rights allow. */
export const TaskWork = ({
  task,
  can,
  chemicals,
  people,
  userName,
  isCleaner,
  independent
}: {
  task: { id: string; status: string; requires_loto: boolean; food_contact: boolean; area_id: string | null; verification_method: string; assigned_personnel_id: string | null; due_at: string; loto_name: string | null }
  can: { clean: boolean; verify: boolean; manage: boolean }
  chemicals: ChemicalChoice[]
  people: Choice[]
  userName: string
  isCleaner: boolean
  independent: boolean
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [loto, setLoto] = useState(false)
  const [used, setUsed] = useState<Record<string, string>>({})
  const [before, setBefore] = useState<string[]>([])
  const [after, setAfter] = useState<string[]>([])
  const [issues, setIssues] = useState('')
  const [notes, setNotes] = useState('')
  const [signature, setSignature] = useState<Signature | null>(null)
  const [method, setMethod] = useState(task.verification_method)
  const [rlu, setRlu] = useState('')
  const [verifyNotes, setVerifyNotes] = useState('')
  const [verifyPhotos, setVerifyPhotos] = useState<string[]>([])
  const [verifySignature, setVerifySignature] = useState<Signature | null>(null)
  const [severity, setSeverity] = useState('')
  const [assignee, setAssignee] = useState(task.assigned_personnel_id || '')
  const [due, setDue] = useState(localInput(task.due_at))
  const photoUrl = `/sanitation/tasks/${task.id}/photos`
  const usable = chemicals.filter(chemical => (!task.food_contact || chemical.food_contact_approved) && !(task.area_id && chemical.restricted_area_ids.includes(task.area_id)))

  const run = (work: () => Promise<{ error?: string; message?: string; warning?: string }>) =>
    startTransition(async () => {
      const result = await work()

      if (result.error) return void toast('error', result.error)
      toast('success', result.message || 'Saved.')
      if (result.warning) toast('error', result.warning)
      router.refresh()
    })

  const startable = task.status === 'scheduled' || task.status === 'reclean_required'

  return (
    <div className='flex flex-col gap-6'>
      {can.clean && startable ? (
        <section className='flex flex-col gap-3 rounded-md border p-4' data-start-task>
          <h2 className='text-lg font-semibold'>{task.status === 'reclean_required' ? 'Start the reclean' : 'Start cleaning'}</h2>
          {task.requires_loto ? (
            <Check checked={loto} onChange={setLoto} name='loto_confirmed'>
              Lockout applied and energy isolated{task.loto_name ? ` (${task.loto_name})` : ''}
            </Check>
          ) : null}
          <div>
            <Button type='button' disabled={pending || (task.requires_loto && !loto)} onClick={() => run(() => startCleaning(task.id, loto))}>
              Start
            </Button>
          </div>
        </section>
      ) : null}

      {can.clean && task.status === 'in_progress' ? (
        <section className='flex flex-col gap-4 rounded-md border p-4' data-complete-task>
          <h2 className='text-lg font-semibold'>Finish cleaning</h2>
          <div className='grid gap-4 md:grid-cols-2'>
            <PhotoPicker url={photoUrl} photos={before} onChange={setBefore} label='Before photos' name='before_photo' />
            <PhotoPicker url={photoUrl} photos={after} onChange={setAfter} label='After photos' name='after_photo' />
          </div>
          <fieldset className='flex flex-col gap-2'>
            <legend className='text-sm font-medium'>Chemicals used</legend>
            {usable.length ? (
              usable.map(chemical => (
                <div key={chemical.id} className='flex flex-wrap items-center gap-2'>
                  <Check
                    checked={chemical.id in used}
                    onChange={on =>
                      setUsed(current => {
                        const next = { ...current }

                        if (on) next[chemical.id] = chemical.concentration || ''
                        else delete next[chemical.id]

                        return next
                      })
                    }
                  >
                    {chemical.name}
                  </Check>
                  {chemical.id in used ? (
                    <input
                      value={used[chemical.id]}
                      onChange={event => setUsed(current => ({ ...current, [chemical.id]: event.target.value }))}
                      className={field + ' max-w-48'}
                      placeholder='Concentration'
                      aria-label={`${chemical.name} concentration`}
                    />
                  ) : null}
                </div>
              ))
            ) : (
              <p className='text-textSecondary text-sm'>No sanitation chemicals are allowed for this task.</p>
            )}
          </fieldset>
          <label className={label}>
            Issues found
            <textarea name='issues_found' value={issues} onChange={event => setIssues(event.target.value)} className={field} rows={2} maxLength={4000} />
          </label>
          <label className={label}>
            Notes
            <textarea name='notes' value={notes} onChange={event => setNotes(event.target.value)} className={field} rows={2} maxLength={4000} />
          </label>
          <SignatureBlock who='Cleaner' defaultName={userName} onChange={setSignature} />
          <div>
            <Button
              type='button'
              disabled={pending}
              data-finish-task
              onClick={() => {
                if (!signature) return void toast('error', 'Sign to finish: type your name or draw a signature.')
                run(() =>
                  completeCleaning(task.id, {
                    chemicals_used: Object.entries(used).map(([id, concentration]) => ({ id, concentration })),
                    before_photos: before,
                    after_photos: after,
                    issues_found: issues,
                    notes,
                    signature
                  })
                )
              }}
            >
              {pending ? 'Saving…' : 'Cleaning done'}
            </Button>
          </div>
        </section>
      ) : null}

      {can.verify && task.status === 'awaiting_verification' ? (
        independent && isCleaner ? (
          <p className='text-textSecondary rounded-md border p-4 text-sm'>This location needs independent verification, so someone other than the cleaner verifies it.</p>
        ) : (
          <section className='flex flex-col gap-4 rounded-md border p-4' data-verify-task>
            <h2 className='text-lg font-semibold'>Verify the cleaning</h2>
            <div className='grid gap-4 md:grid-cols-2'>
              <label className={label}>
                Method
                <select name='method' value={method} onChange={event => setMethod(event.target.value)} className={field}>
                  {Object.entries(VERIFICATION_METHODS).map(([key, text]) => (
                    <option key={key} value={key}>
                      {text}
                    </option>
                  ))}
                </select>
              </label>
              {method === 'atp' ? (
                <label className={label}>
                  ATP reading (RLU)
                  <input name='atp_rlu' inputMode='decimal' value={rlu} onChange={event => setRlu(event.target.value)} className={field} />
                </label>
              ) : null}
            </div>
            <label className={label}>
              Notes (what still needs cleaning, if it failed)
              <textarea name='verify_notes' value={verifyNotes} onChange={event => setVerifyNotes(event.target.value)} className={field} rows={2} maxLength={4000} />
            </label>
            <PhotoPicker url={photoUrl} photos={verifyPhotos} onChange={setVerifyPhotos} label='Photos' name='verify_photo' />
            <label className={label + ' max-w-sm'}>
              If it fails, also record a finding
              <select name='finding_severity' value={severity} onChange={event => setSeverity(event.target.value)} className={field}>
                <option value=''>No finding</option>
                {Object.entries(SEVERITY_LABELS).map(([key, text]) => (
                  <option key={key} value={key}>
                    {text}
                  </option>
                ))}
              </select>
            </label>
            <SignatureBlock who='Verifier' defaultName={userName} onChange={setVerifySignature} />
            <div className='flex flex-wrap gap-2'>
              {(['pass', 'fail'] as const).map(result => (
                <Button
                  key={result}
                  type='button'
                  variant={result === 'pass' ? 'default' : 'destructive'}
                  disabled={pending}
                  data-verify={result}
                  onClick={() => {
                    if (!verifySignature) return void toast('error', 'Sign to verify: type your name or draw a signature.')
                    if (result === 'fail' && !verifyNotes.trim()) return void toast('error', 'Say what still needs cleaning.')
                    run(() =>
                      verifyCleaning(task.id, { method, result, atp_rlu: rlu, notes: verifyNotes, photos: verifyPhotos, signature: verifySignature, finding_severity: severity })
                    )
                  }}
                >
                  {result === 'pass' ? 'Passed' : 'Failed: reclean'}
                </Button>
              ))}
            </div>
          </section>
        )
      ) : null}

      {can.manage && ['scheduled', 'in_progress', 'reclean_required'].includes(task.status) ? (
        <section className='flex flex-col gap-3 rounded-md border p-4 print:hidden'>
          <h2 className='text-lg font-semibold'>Assignment</h2>
          <div className='grid gap-4 md:grid-cols-2'>
            <label className={label}>
              Assigned to
              <select value={assignee} onChange={event => setAssignee(event.target.value)} className={field}>
                <option value=''>Anyone</option>
                {people.map(person => (
                  <option key={person.id} value={person.id}>
                    {person.name}
                  </option>
                ))}
              </select>
            </label>
            <label className={label}>
              Due
              <input type='datetime-local' value={due} onChange={event => setDue(event.target.value)} className={field} />
            </label>
          </div>
          <div className='flex flex-wrap gap-2'>
            <Button type='button' variant='outline' disabled={pending} onClick={() => run(() => assignCleaning(task.id, assignee, toIso(due)))}>
              Save assignment
            </Button>
            <Button
              type='button'
              variant='outline'
              disabled={pending}
              data-cancel-task
              onClick={() => {
                const reason = window.prompt('Why is this task cancelled?')

                if (reason?.trim()) run(() => cancelCleaning(task.id, reason))
              }}
            >
              Cancel task
            </Button>
          </div>
        </section>
      ) : null}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Compressed air
// ---------------------------------------------------------------------------

const AirChecks = ({ values, onChange, locked }: { values: Record<string, unknown>; onChange: (key: string, value: boolean) => void; locked?: Record<string, unknown> }) => (
  <fieldset className='flex flex-col gap-2 rounded-md border p-3' data-air-checks>
    <legend className='px-1 text-sm font-medium'>Before blowing down (OSHA 1910.272(j)(3))</legend>
    {AIR_CHECKS.map(check => (
      <Check key={check.key} checked={Boolean(values[check.key] || locked?.[check.key])} onChange={value => onChange(check.key, value)} name={check.key}>
        {check.label}
        {check.required ? <span className='text-destructive'> *</span> : null}
      </Check>
    ))}
    <p className='text-textSecondary text-xs'>* Needed before a manager can approve.</p>
  </fieldset>
)

export const AirRequestForm = ({ initial, locations, areas }: { initial: AirValues; locations: Choice[]; areas: Located[] }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState(initial)
  const set = (key: keyof AirValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-air-form
      onSubmit={event => {
        event.preventDefault()
        startTransition(async () => {
          const result = await requestAir({ ...values, planned_at: toIso(values.planned_at) })

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Sent.')
          router.push('/sanitation/air/' + result.id)
          router.refresh()
        })
      }}
    >
      <div className='grid gap-4 md:grid-cols-2'>
        <label className={label}>
          Location
          <select name='location_id' value={values.location_id} onChange={event => setValues(current => ({ ...current, location_id: event.target.value, area_id: '' }))} className={field}>
            <option value=''>Choose</option>
            {locations.map(location => (
              <option key={location.id} value={location.id}>
                {location.name}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Area
          <select name='area_id' value={values.area_id} onChange={set('area_id')} className={field}>
            <option value=''>Describe it below</option>
            {areas
              .filter(area => area.location_id === values.location_id)
              .map(area => (
                <option key={area.id} value={area.id}>
                  {area.name}
                </option>
              ))}
          </select>
        </label>
        <label className={label}>
          Where exactly
          <input name='area_description' value={values.area_description} onChange={set('area_description')} className={field} maxLength={500} placeholder='For example "Head house rafters, 4th floor"' />
        </label>
        <label className={label}>
          Planned for
          <input name='planned_at' type='datetime-local' value={values.planned_at} onChange={set('planned_at')} className={field} />
        </label>
      </div>
      <label className={label}>
        Why compressed air (vacuuming or sweeping isn’t enough because…)
        <textarea name='reason' value={values.reason} onChange={set('reason')} className={field} rows={3} maxLength={4000} />
      </label>
      <AirChecks values={values} onChange={(key, value) => setValues(current => ({ ...current, [key]: value }))} />
      <div>
        <Button type='submit' disabled={pending}>
          {pending ? 'Sending…' : 'Send for approval'}
        </Button>
      </div>
    </form>
  )
}

export const AirActions = ({
  request,
  moves
}: {
  request: { id: string; status: string } & Record<(typeof AIR_CHECKS)[number]['key'], boolean>
  moves: AirMove[]
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [checks, setChecks] = useState<Record<string, boolean>>({})
  const [note, setNote] = useState('')
  const merged = Object.fromEntries(AIR_CHECKS.map(check => [check.key, Boolean(checks[check.key] || request[check.key])]))
  const missing = airMissing(merged)

  if (!moves.length) return null

  const LABELS: Record<AirMove, string> = { approve: 'Approve', deny: 'Deny', complete: 'Blowdown done', verify: 'Area checked', cancel: 'Cancel request' }

  return (
    <section className='flex flex-col gap-3 rounded-md border p-4 print:hidden' data-air-actions>
      {moves.includes('approve') ? <AirChecks values={checks} locked={request} onChange={(key, value) => setChecks(current => ({ ...current, [key]: value }))} /> : null}
      <label className={label}>
        Note{moves.includes('deny') ? ' (a reason is needed to deny)' : ''}
        <textarea name='note' value={note} onChange={event => setNote(event.target.value)} className={field} rows={2} maxLength={2000} />
      </label>
      <div className='flex flex-wrap gap-2'>
        {moves.map(move => (
          <Button
            key={move}
            type='button'
            variant={move === 'approve' || move === 'complete' || move === 'verify' ? 'default' : 'outline'}
            disabled={pending || (move === 'approve' && missing.length > 0)}
            data-air-move={move}
            onClick={() => {
              if (move === 'deny' && !note.trim()) return void toast('error', 'Say why the request is denied.')
              startTransition(async () => {
                const result = await moveAir(request.id, move, { note, ...merged })

                if (result.error) return void toast('error', result.error)
                toast('success', result.message || 'Saved.')
                setNote('')
                router.refresh()
              })
            }}
          >
            {LABELS[move]}
          </Button>
        ))}
      </div>
      {moves.includes('approve') && missing.length ? <p className='text-textSecondary text-xs'>To approve, confirm: {missing.join('; ')}.</p> : null}
    </section>
  )
}
