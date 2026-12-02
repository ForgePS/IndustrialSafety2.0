'use client'

import { searchEmployees } from '@/app/(back)/messaging/announcements/actions'
import PeoplePicker from '@/components/messaging/PeoplePicker'
import type { PickerPerson, Place } from '@/lib/forgeMessagingServer'

export type AudienceValue = { locationIds: string[]; departmentIds: string[]; people: PickerPerson[] }

export const Checks = ({ label, name, options, selected, onChange, empty }: { label: string; name: string; options: Place[]; selected: string[]; onChange: (ids: string[]) => void; empty: string }) => (
  <fieldset className='flex min-w-0 flex-col gap-1'>
    <legend className='mb-1 text-sm font-medium'>{label}</legend>
    <div className='flex max-h-48 flex-col gap-1 overflow-y-auto'>
      {options.map(option => (
        <label key={option.id} className='flex items-center gap-2 text-sm'>
          <input
            type='checkbox'
            name={name}
            value={option.id}
            checked={selected.includes(option.id)}
            onChange={() => onChange(selected.includes(option.id) ? selected.filter(id => id !== option.id) : [...selected, option.id])}
          />
          <span className='min-w-0 break-words'>{option.name}</span>
        </label>
      ))}
    </div>
    {options.length ? null : <span className='text-textSecondary text-xs'>{empty}</span>}
  </fieldset>
)

/** Port slice 26: locations, departments and people, for saved groups and announcements. */
const AudienceFields = ({
  value,
  onChange,
  locations,
  departments,
  companyWide
}: {
  value: AudienceValue
  onChange: (value: AudienceValue) => void
  locations: Place[]
  departments: Place[]

  /** Departments and people can be at any site, so only someone with the whole company can pick them. */
  companyWide: boolean
}) => (
  <div className='flex flex-col gap-4'>
    <div className='grid gap-4 md:grid-cols-2'>
      <Checks label='Locations' name='locationIds' options={locations} selected={value.locationIds} onChange={locationIds => onChange({ ...value, locationIds })} empty='No locations to pick.' />
      {companyWide ? (
        <Checks
          label='Departments'
          name='departmentIds'
          options={departments}
          selected={value.departmentIds}
          onChange={departmentIds => onChange({ ...value, departmentIds })}
          empty='No departments set up.'
        />
      ) : null}
    </div>
    {companyWide ? <PeoplePicker label='Employees' selected={value.people} onChange={people => onChange({ ...value, people })} search={searchEmployees} /> : null}
  </div>
)

export default AudienceFields
