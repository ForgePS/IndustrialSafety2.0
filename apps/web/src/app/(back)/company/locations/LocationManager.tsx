'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { Input } from '@repo/ui/components/ui/input'
import { Label } from '@repo/ui/components/ui/label'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@repo/ui/components/ui/table'
import { toast } from '@repo/ui/utils/toast'

import { saveLocation, setLocationActive } from './actions'

export type LocationRow = {
  id: string
  name: string
  code: string | null
  divisionId: string | null
  address1: string | null
  address2: string | null
  city: string | null
  region: string | null
  postalCode: string | null
  country: string
  isActive: boolean
  people: number
  departments: number
}

type DivisionOption = { id: string; label: string; isActive: boolean }

const empty = { id: '', name: '', code: '', division_id: '', address_line_1: '', address_line_2: '', city: '', state_region: '', postal_code: '', country_code: 'US' }

type FieldKey = Exclude<keyof typeof empty, 'id' | 'division_id'>

const FIELDS: { key: FieldKey; label: string; max: number; width: string }[] = [
  { key: 'address_line_1', label: 'Address', max: 300, width: 'md:col-span-6' },
  { key: 'address_line_2', label: 'Address line 2', max: 300, width: 'md:col-span-6' },
  { key: 'city', label: 'City', max: 100, width: 'md:col-span-4' },
  { key: 'state_region', label: 'State or region', max: 100, width: 'md:col-span-3' },
  { key: 'postal_code', label: 'Postal code', max: 20, width: 'md:col-span-3' },
  { key: 'country_code', label: 'Country code', max: 2, width: 'md:col-span-2' }
]

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

const inUse = (item: LocationRow) =>
  [item.people ? count(item.people, 'person', 'people') : null, item.departments ? count(item.departments, 'department', 'departments') : null].filter(Boolean).join(' and ')

const LocationManager = ({ locations, divisions }: { locations: LocationRow[]; divisions: DivisionOption[] }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [form, setForm] = useState(empty)
  const [confirming, setConfirming] = useState<string | null>(null)

  const run = (action: () => Promise<{ error?: string; message?: string }>, after?: () => void) => {
    startTransition(async () => {
      const result = await action()

      if (result.error) return void toast('error', result.error)
      toast('success', result.message || 'Saved.')
      after?.()
      router.refresh()
    })
  }

  const submit = () => {
    const { id, ...values } = form

    run(() => saveLocation({ ...values, ...(id ? { id } : {}) }), () => setForm(empty))
  }

  const setActive = (id: string, active: boolean) => run(() => setLocationActive({ id, active }), () => setConfirming(null))

  const edit = (item: LocationRow) => {
    setForm({
      id: item.id,
      name: item.name,
      code: item.code || '',
      division_id: item.divisionId || '',
      address_line_1: item.address1 || '',
      address_line_2: item.address2 || '',
      city: item.city || '',
      state_region: item.region || '',
      postal_code: item.postalCode || '',
      country_code: item.country
    })
    document.getElementById('location-name')?.focus()
  }

  const input = (key: FieldKey, label: string, max: number, width: string) => (
    <div key={key} className={width}>
      <Label htmlFor={`location-${key}`}>{label}</Label>
      <Input
        id={`location-${key}`}
        className='mt-2'
        maxLength={max}
        value={form[key]}
        disabled={pending}
        onChange={event => setForm(current => ({ ...current, [key]: event.target.value }))}
      />
    </div>
  )

  return (
    <div className='flex flex-col gap-6'>
      <Card>
        <CardHeader>
          <CardTitle>{form.id ? 'Edit Location' : 'Add Location'}</CardTitle>
          <CardDescription>Location names must be unique within the company. To add many at once, use a Locations import in the Import Center.</CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className='grid grid-cols-1 gap-5 md:grid-cols-12'
            onSubmit={event => {
              event.preventDefault()
              submit()
            }}
          >
            <div className='md:col-span-5'>
              <Label htmlFor='location-name'>Location Name</Label>
              <Input
                id='location-name'
                className='mt-2'
                required
                maxLength={150}
                value={form.name}
                disabled={pending}
                onChange={event => setForm(current => ({ ...current, name: event.target.value }))}
              />
            </div>
            {input('code', 'Code', 32, 'md:col-span-3')}
            <div className='md:col-span-4'>
              <Label htmlFor='location-division'>Division</Label>
              <select
                id='location-division'
                className='border-input bg-card text-textSecondary mt-2 h-[38px] w-full rounded-md border px-3 disabled:opacity-60'
                value={form.division_id}
                disabled={pending}
                onChange={event => setForm(current => ({ ...current, division_id: event.target.value }))}
              >
                <option value=''>No Division</option>
                {divisions
                  .filter(item => item.isActive || item.id === form.division_id)
                  .map(item => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                      {item.isActive ? '' : ' (inactive)'}
                    </option>
                  ))}
              </select>
            </div>
            {FIELDS.map(item => input(item.key, item.label, item.max, item.width))}
            <div className='flex flex-wrap gap-3 md:col-span-12'>
              <Button type='submit' disabled={pending}>
                {form.id ? 'Save Location' : 'Add Location'}
              </Button>
              {form.id ? (
                <Button type='button' variant='tonalDefault' disabled={pending} onClick={() => setForm(empty)}>
                  Cancel
                </Button>
              ) : null}
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Location</TableHead>
              <TableHead>Address</TableHead>
              <TableHead>Division</TableHead>
              <TableHead>People</TableHead>
              <TableHead>Departments</TableHead>
              <TableHead className='text-right'>Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {locations.length ? (
              locations.map(item => (
                <TableRow key={item.id} data-testid={`location-row-${item.name}`}>
                  <TableCell>
                    <div className='text-textPrimary font-semibold'>
                      {item.name}
                      {item.code ? ` (${item.code})` : ''}
                    </div>
                    {!item.isActive ? (
                      <Badge size='sm' variant='secondary'>
                        Inactive
                      </Badge>
                    ) : null}
                  </TableCell>
                  <TableCell>{[item.address1, item.address2, item.city, [item.region, item.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', ') || '—'}</TableCell>
                  <TableCell>{divisions.find(division => division.id === item.divisionId)?.label || '—'}</TableCell>
                  <TableCell>{item.people}</TableCell>
                  <TableCell>{item.departments}</TableCell>
                  <TableCell className='text-right'>
                    {confirming === item.id ? (
                      <div className='flex flex-col items-end gap-2' role='alert'>
                        <span className='text-textSecondary max-w-xs whitespace-normal text-sm'>Used by {inUse(item)}. They keep it, but it won&apos;t be offered for anything new.</span>
                        <div className='flex gap-2'>
                          <Button size='sm' disabled={pending} onClick={() => setActive(item.id, false)}>
                            Deactivate anyway
                          </Button>
                          <Button size='sm' variant='outline' disabled={pending} onClick={() => setConfirming(null)}>
                            Keep active
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className='flex justify-end gap-2'>
                        <Button size='sm' variant='outline' disabled={pending} onClick={() => edit(item)}>
                          Edit
                        </Button>
                        <Button
                          size='sm'
                          variant='outline'
                          disabled={pending}
                          onClick={() => (item.isActive && inUse(item) ? setConfirming(item.id) : setActive(item.id, !item.isActive))}
                        >
                          {item.isActive ? 'Deactivate' : 'Reactivate'}
                        </Button>
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell colSpan={6} className='py-8 text-center'>
                  No locations yet.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </Card>
    </div>
  )
}

export default LocationManager
