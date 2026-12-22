'use client'

import { useState } from 'react'

import { toast } from '@repo/ui/utils/toast'

import { SeverityBadge } from '@/components/warehouse/WarehouseBadges'
import type { MeasurementKind, Severity } from '@/lib/forgeWarehouseRules'
import { COMPONENT_LABELS, DAMAGE_CAUSE_LABELS, damageProblems, effectiveSeverity, MEASUREMENT_KIND_LABELS, numberOrNull, SEVERITY_LABELS } from '@/lib/forgeWarehouseRules'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

export type DamageRow = {
  bay: string
  level: string
  component: string
  measurement_kind: string
  measurement_mm: string
  span_mm: string
  severity: string
  description: string
  photo_paths: string[]

  /** Slice 24d: what caused it, and the forklift for a forklift impact ('' for none). */
  cause: string
  forklift_id: string
}

/** A forklift the in-app forms offer (the QR forms ask only for the cause). */
export type ForkliftOption = { id: string; name: string }

export const emptyDamage = (): DamageRow => ({ bay: '', level: '', component: 'upright', measurement_kind: 'none', measurement_mm: '', span_mm: '', severity: '', description: '', photo_paths: [], cause: 'unknown', forklift_id: '' })

/** The grade that will be stored, from the chosen grade and the measurement. */
export const rowSeverity = (row: DamageRow) =>
  effectiveSeverity((row.severity || null) as Severity | null, row.measurement_kind as MeasurementKind, numberOrNull(row.measurement_mm), numberOrNull(row.span_mm))

export const rowProblems = (row: DamageRow) =>
  damageProblems({
    component: row.component,
    measurement_kind: row.measurement_kind as MeasurementKind,
    measurement_mm: numberOrNull(row.measurement_mm),
    span_mm: numberOrNull(row.span_mm),
    severity: (row.severity || null) as Severity | null,
    description: row.description
  })

/** Upload one photo to a rack's folder; the server returns the stored path. */
export const uploadRackPhoto = async (uploadUrl: string, file: File) => {
  const body = new FormData()

  body.append('file', file)

  const response = await fetch(uploadUrl, { method: 'POST', body }).catch(() => {
    throw new Error('No connection. The photo was not sent; try again when you have a signal.')
  })

  const json = await response.json().catch(() => ({}))

  if (!response.ok || !json.path) throw new Error(json.error || 'Unable to upload the photo.')

  return json.path as string
}

/**
 * Port slice 24: one damage entry. The grade follows the measurement (SEMA / RMI limits) and the person may only make
 * it worse; the grade that will be stored shows live.
 */
const DamageFields = ({
  index,
  row,
  onChange,
  onRemove,
  uploadUrl,
  forklifts
}: {
  index: number
  row: DamageRow
  onChange: (row: DamageRow) => void
  onRemove?: () => void
  uploadUrl: string | null
  forklifts?: ForkliftOption[] | null
}) => {
  const [uploading, setUploading] = useState(false)
  const set = (key: keyof DamageRow) => (event: { target: { value: string } }) => onChange({ ...row, [key]: event.target.value })
  const severity = rowSeverity(row)
  const problems = rowProblems(row)
  const beam = row.measurement_kind === 'beam_loaded' || row.measurement_kind === 'beam_residual'

  return (
    <fieldset className='flex flex-col gap-3 rounded-md border p-4' data-damage-row={index}>
      <legend className='flex items-center gap-2 px-1 text-sm font-semibold'>
        Damage {index + 1} {severity ? <SeverityBadge severity={severity} /> : <span className='text-textSecondary text-xs font-normal'>not graded yet</span>}
      </legend>
      <div className='grid gap-3 md:grid-cols-4'>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Bay
          <input name={`damage_${index}_bay`} value={row.bay} maxLength={40} onChange={set('bay')} className={field} />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Level
          <input name={`damage_${index}_level`} value={row.level} maxLength={40} onChange={set('level')} className={field} />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium md:col-span-2'>
          Part
          <select name={`damage_${index}_component`} value={row.component} onChange={set('component')} className={field}>
            {Object.entries(COMPONENT_LABELS).map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium md:col-span-2'>
          Measured
          <select name={`damage_${index}_measurement_kind`} value={row.measurement_kind} onChange={set('measurement_kind')} className={field}>
            {Object.entries(MEASUREMENT_KIND_LABELS).map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        </label>
        {row.measurement_kind !== 'none' ? (
          <label className='flex flex-col gap-1 text-sm font-medium'>
            {beam ? 'Deflection (mm)' : 'Out of plumb over 1 m (mm)'}
            <input name={`damage_${index}_measurement_mm`} inputMode='decimal' value={row.measurement_mm} onChange={set('measurement_mm')} className={field} />
          </label>
        ) : null}
        {beam ? (
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Beam span (mm)
            <input name={`damage_${index}_span_mm`} inputMode='decimal' value={row.span_mm} onChange={set('span_mm')} className={field} />
          </label>
        ) : null}
        <label className='flex flex-col gap-1 text-sm font-medium md:col-span-2'>
          Grade
          <select name={`damage_${index}_severity`} value={row.severity} onChange={set('severity')} className={field}>
            <option value=''>{row.measurement_kind === 'none' ? 'Choose' : 'From the measurement'}</option>
            {Object.entries(SEVERITY_LABELS).map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className='grid gap-3 md:grid-cols-4'>
        <label className='flex flex-col gap-1 text-sm font-medium md:col-span-2'>
          What caused it
          <select
            name={`damage_${index}_cause`}
            value={row.cause || 'unknown'}
            onChange={event => onChange({ ...row, cause: event.target.value, forklift_id: event.target.value === 'forklift_impact' ? row.forklift_id : '' })}
            className={field}
            data-damage-cause={index}
          >
            {Object.entries(DAMAGE_CAUSE_LABELS).map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        </label>
        {forklifts && row.cause === 'forklift_impact' ? (
          <label className='flex flex-col gap-1 text-sm font-medium md:col-span-2'>
            Forklift (if known)
            <select name={`damage_${index}_forklift_id`} value={row.forklift_id} onChange={set('forklift_id')} className={field} data-damage-forklift={index}>
              <option value=''>Not known</option>
              {forklifts.map(item => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      <label className='flex flex-col gap-1 text-sm font-medium'>
        What is damaged
        <textarea name={`damage_${index}_description`} rows={2} value={row.description} maxLength={2000} onChange={set('description')} className={field} />
      </label>
      {uploadUrl ? (
        <div className='flex flex-wrap items-center gap-3 text-sm'>
          <label className='font-medium'>
            Photos{' '}
            <input
              type='file'
              accept='image/jpeg,image/png,image/webp'
              name={`damage_${index}_photo`}
              disabled={uploading || row.photo_paths.length >= 10}
              onChange={async event => {
                const file = event.target.files?.[0]

                event.target.value = ''
                if (!file) return
                setUploading(true)

                try {
                  const path = await uploadRackPhoto(uploadUrl, file)

                  onChange({ ...row, photo_paths: [...row.photo_paths, path] })
                } catch (error) {
                  toast('error', error instanceof Error ? error.message : 'Unable to upload the photo.')
                } finally {
                  setUploading(false)
                }
              }}
            />
          </label>
          <span className='text-textSecondary' data-damage-photos={row.photo_paths.length}>
            {uploading ? 'Uploading...' : `${row.photo_paths.length} photo${row.photo_paths.length === 1 ? '' : 's'}`}
          </span>
          {row.photo_paths.length ? (
            <button type='button' className='text-primary text-xs hover:underline' onClick={() => onChange({ ...row, photo_paths: [] })}>
              Remove photos
            </button>
          ) : null}
        </div>
      ) : null}
      {severity === 'red' ? <p className='text-error text-sm'>Red: offload the bays this part carries and isolate them now. The rack goes out of service.</p> : null}
      {severity === 'amber' ? <p className='text-warning text-sm'>Amber: the rack is restricted until this is repaired; do not reload the affected bays once emptied.</p> : null}
      {problems.length ? (
        <ul className='text-warning list-disc pl-5 text-xs' data-damage-problems={problems.length}>
          {problems.map(problem => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      ) : null}
      {onRemove ? (
        <div>
          <button type='button' className='text-error text-xs hover:underline' onClick={onRemove} data-remove-damage={index}>
            Remove this damage entry
          </button>
        </div>
      ) : null}
    </fieldset>
  )
}

export default DamageFields
