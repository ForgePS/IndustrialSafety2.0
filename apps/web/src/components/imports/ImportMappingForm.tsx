'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { saveImportMapping, validateImport } from '@/app/(back)/imports/actions'
import ImportValueMatching from '@/components/imports/ImportValueMatching'
import type { ValueSurvey } from '@/lib/forgeImportAdapters'
import type { ImportField, ImportType, ValueMaps } from '@/lib/forgeImportRules'
import { DEFAULT_LOCATION_TYPES, mappingProblems } from '@/lib/forgeImportRules'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

type Props = {
  jobId: string
  type: ImportType
  headers: string[]
  sample: Record<string, string>
  fields: ImportField[]
  initialMapping: Record<string, string | null>
  initialOptions: { duplicate_mode?: string; default_location_id?: string | null; approve_records?: boolean; value_maps?: ValueMaps }
  locations: { id: string; name: string }[]
  vehicleColumns: { header: string; label: string | null }[] | null
  editable: boolean
  canApproveTraining: boolean
  checked: boolean

  /** Slice 23f: values that need matching by hand. */
  survey?: ValueSurvey
}

/**
 * Port slice 23: map the file's columns to the import's fields (required fields flagged), choose how duplicates are
 * handled and any defaults, then check the file. The mapping can be saved for the next file of the same layout.
 */
const ImportMappingForm = ({ jobId, type, headers, sample, fields, initialMapping, initialOptions, locations, vehicleColumns, editable, canApproveTraining, checked, survey = [] }: Props) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [mapping, setMapping] = useState<Record<string, string | null>>(initialMapping)
  const [mode, setMode] = useState(initialOptions.duplicate_mode === 'update' ? 'update' : 'skip')
  const [location, setLocation] = useState(initialOptions.default_location_id || '')
  const [approve, setApprove] = useState(Boolean(initialOptions.approve_records))
  const [valueMaps, setValueMaps] = useState<ValueMaps>(initialOptions.value_maps || {})
  const [profileName, setProfileName] = useState('')
  const used = new Set(Object.values(mapping).filter(Boolean) as string[])
  const problems = type === 'vehicles' ? [] : mappingProblems(type, mapping)
  const options = { duplicate_mode: mode, default_location_id: location || null, approve_records: approve, value_maps: valueMaps }

  return (
    <div className='flex flex-col gap-4' data-import-mapping>
      {vehicleColumns ? (
        <div className='flex flex-col gap-2'>
          <p className='text-textSecondary text-sm'>Vehicle columns are read the same way as the fleet import: the Forge 1.0 fleet template or a Forge inventory export.</p>
          <table className='w-full border-collapse text-sm'>
            <thead>
              <tr className='border-b text-left'>
                <th className='px-3 py-2 font-semibold'>Column in the file</th>
                <th className='px-3 py-2 font-semibold'>Fills</th>
              </tr>
            </thead>
            <tbody>
              {vehicleColumns.map(column => (
                <tr key={column.header} className='border-b last:border-0' data-mapping-row={column.header}>
                  <td className='px-3 py-2'>{column.header}</td>
                  <td className='px-3 py-2'>{column.label || <span className='text-textSecondary'>Not imported</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <table className='w-full border-collapse text-sm'>
          <thead>
            <tr className='border-b text-left'>
              <th className='px-3 py-2 font-semibold'>Column in the file</th>
              <th className='px-3 py-2 font-semibold'>First value</th>
              <th className='px-3 py-2 font-semibold'>Imports into</th>
            </tr>
          </thead>
          <tbody>
            {headers.map(header => (
              <tr key={header} className='border-b last:border-0' data-mapping-row={header}>
                <td className='px-3 py-2 font-medium'>{header}</td>
                <td className='text-textSecondary max-w-xs truncate px-3 py-2'>{sample[header] || ''}</td>
                <td className='px-3 py-2'>
                  <select
                    aria-label={`Field for ${header}`}
                    name={`map:${header}`}
                    className={field}
                    disabled={!editable || pending}
                    value={mapping[header] || ''}
                    onChange={event => setMapping(current => ({ ...current, [header]: event.target.value || null }))}
                  >
                    <option value=''>Not imported</option>
                    {fields.map(item => (
                      <option key={item.key} value={item.key} disabled={used.has(item.key) && mapping[header] !== item.key}>
                        {item.label}
                        {item.required ? ' (required)' : ''}
                      </option>
                    ))}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {!vehicleColumns ? (
        <p className='text-textSecondary text-xs' data-required-fields>
          Required:{' '}
          {fields
            .filter(item => item.required)
            .map(item => (
              <span key={item.key} className={used.has(item.key) ? 'text-success' : 'text-error font-medium'} data-required-field={item.key} data-mapped={used.has(item.key) ? 'yes' : 'no'}>
                {item.label}{' '}
              </span>
            ))}
        </p>
      ) : null}

      {problems.length && editable ? (
        <ul className='text-error list-disc pl-5 text-sm' data-mapping-problems>
          {problems.map(problem => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      ) : null}

      {!vehicleColumns ? (
        <ImportValueMatching
          survey={survey}
          valueMaps={valueMaps}
          disabled={!editable || pending}
          onChange={(fieldKey, key, value) =>
            setValueMaps(current => {
              const entries = { ...(current[fieldKey] || {}) }

              if (value === undefined) delete entries[key]
              else entries[key] = value

              return { ...current, [fieldKey]: entries }
            })
          }
        />
      ) : null}

      <fieldset disabled={!editable || pending} className='grid gap-4 md:grid-cols-2'>
        <div className='flex flex-col gap-1 text-sm font-medium'>
          When a row matches an existing record
          <label className='flex items-center gap-2 font-normal'>
            <input type='radio' name='duplicate_mode' value='skip' checked={mode === 'skip'} onChange={() => setMode('skip')} />
            Skip it (leave the record as it is)
          </label>
          <label className='flex items-center gap-2 font-normal'>
            <input type='radio' name='duplicate_mode' value='update' checked={mode === 'update'} onChange={() => setMode('update')} disabled={type === 'training_completions'} />
            Update it with the columns the file has (empty cells never clear a value)
          </label>
        </div>
        {DEFAULT_LOCATION_TYPES.includes(type) ? (
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Location for rows that name none
            <select name='default_location_id' className={field} value={location} onChange={event => setLocation(event.target.value)}>
              <option value=''>None</option>
              {locations.map(item => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {type === 'training_completions' && canApproveTraining ? (
          <label className='flex items-center gap-2 text-sm font-medium'>
            <input type='checkbox' name='approve_records' checked={approve} onChange={event => setApprove(event.target.checked)} />
            Approve the imported records (they are past training already signed off)
          </label>
        ) : null}
      </fieldset>

      {editable ? (
        <div className='flex flex-wrap items-end gap-3'>
          <Button
            type='button'
            disabled={pending || problems.length > 0}
            data-import-validate
            onClick={() =>
              startTransition(async () => {
                const result = await validateImport(jobId, mapping, options)

                if (result.error) return void toast('error', result.error)
                toast('success', result.message || 'File checked.')
                router.refresh()
              })
            }
          >
            {pending ? 'Checking...' : checked ? 'Check the file again' : 'Check the file'}
          </Button>
          {type !== 'vehicles' ? (
            <div className='flex items-end gap-2'>
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Save this mapping as
                <input name='profile_name' className={field} value={profileName} maxLength={120} placeholder='For example HR export' onChange={event => setProfileName(event.target.value)} />
              </label>
              <Button
                type='button'
                variant='outline'
                disabled={pending || !profileName.trim()}
                data-import-save-mapping
                onClick={() =>
                  startTransition(async () => {
                    const result = await saveImportMapping(type, profileName, mapping, options)

                    if (result.error) return void toast('error', result.error)
                    toast('success', result.message || 'Mapping saved.')
                    setProfileName('')
                  })
                }
              >
                Save mapping
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

export default ImportMappingForm
