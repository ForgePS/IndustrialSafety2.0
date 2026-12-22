'use client'

import type { ValueChoice, ValueSurvey } from '@/lib/forgeImportAdapters'
import type { ValueMaps, ValueMatchField } from '@/lib/forgeImportRules'

const field = 'bg-background w-full min-w-56 rounded-md border px-2 py-1.5 text-sm'

/** The select's value for "leave it blank" ('' is "not matched yet"). */
const BLANK = '__blank__'

type Props = {
  survey: ValueSurvey
  valueMaps: ValueMaps
  disabled: boolean
  onChange: (field: ValueMatchField, key: string, value: string | undefined) => void
}

/** Choices grouped (a department's by location), the item's own group first. */
const grouped = (choices: ValueChoice[], near: string | null) => {
  const groups = new Map<string, ValueChoice[]>()

  for (const choice of choices) groups.set(choice.group, [...(groups.get(choice.group) ?? []), choice])

  return [...groups.entries()].sort(([a], [b]) => (a === near ? -1 : b === near ? 1 : a.localeCompare(b)))
}

/**
 * Port slice 23f: the file's location, division, department and position values that don't match a record by name or code
 * (an HR export's "STUTTGART" for "Stuttgart AR"), each with the records it can stand for. A department is read with
 * its location and division, so "MILL" can be a different department in each.
 */
const ImportValueMatching = ({ survey, valueMaps, disabled, onChange }: Props) => {
  if (!survey.length) return null

  return (
    <div className='flex flex-col gap-4 rounded-md border p-4' data-value-matching>
      <div>
        <h3 className='text-textPrimary text-base font-semibold'>Match the values</h3>
        <p className='text-textSecondary mt-1 text-sm'>
          These values in the file aren&apos;t spelled like anything set up yet. Choose what each one stands for, or leave it blank, then check the file again. Saving the mapping keeps these matches
          for the next file.
        </p>
      </div>
      {survey.map(group => {
        const matched = group.items.filter(item => valueMaps[group.field]?.[item.key] !== undefined).length

        return (
          <div key={group.field} className='flex flex-col gap-2' data-value-group={group.field}>
            <p className='text-sm font-medium'>
              {group.label}{' '}
              <span className={matched === group.items.length ? 'text-success' : 'text-textSecondary'} data-value-group-count>
                ({matched} of {group.items.length} matched)
              </span>
            </p>
            <div className='overflow-x-auto'>
              <table className='w-full border-collapse text-sm'>
                <thead>
                  <tr className='border-b text-left'>
                    <th className='px-3 py-2 font-semibold'>In the file</th>
                    <th className='px-3 py-2 font-semibold'>Rows</th>
                    <th className='px-3 py-2 font-semibold'>Stands for</th>
                  </tr>
                </thead>
                <tbody>
                  {group.items.map(item => {
                    const current = valueMaps[group.field]?.[item.key]
                    const selected = current === undefined ? '' : current === '' ? BLANK : current
                    const known = current === undefined || current === '' || group.choices.some(choice => choice.id === current)

                    return (
                      <tr key={item.key} className='border-b align-top last:border-0' data-value-item={item.key}>
                        <td className='px-3 py-2'>
                          <span className='font-medium'>{item.value}</span>
                          {item.context.length ? <span className='text-textSecondary block text-xs'>{item.context.join(' · ')}</span> : null}
                        </td>
                        <td className='text-textSecondary px-3 py-2'>{item.rows}</td>
                        <td className='px-3 py-2'>
                          <select
                            aria-label={`${group.label}: ${[...item.context, item.value].join(' · ')}`}
                            className={field + (current === undefined ? ' border-warning' : '')}
                            disabled={disabled}
                            value={known ? selected : ''}
                            onChange={event => {
                              const value = event.target.value

                              onChange(group.field, item.key, value === '' ? undefined : value === BLANK ? '' : value)
                            }}
                          >
                            <option value=''>Not matched yet</option>
                            <option value={BLANK}>Leave it blank</option>
                            {grouped(group.choices, item.near).map(([name, choices]) => (
                              <optgroup key={name} label={name === item.near ? `${name} (this row's)` : name}>
                                {choices.map(choice => (
                                  <option key={choice.id} value={choice.id}>
                                    {choice.label}
                                  </option>
                                ))}
                              </optgroup>
                            ))}
                          </select>
                          {!known ? <p className='text-error mt-1 text-xs'>The record chosen before is no longer active.</p> : null}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )
      })}
    </div>
  )
}

export default ImportValueMatching
