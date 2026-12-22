import type { Metadata } from 'next'
import { TbPhone } from 'react-icons/tb'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import EmergencyNumberForm from '@/components/emergency/EmergencyNumberForm'
import EmergencyTabs from '@/components/emergency/EmergencyTabs'
import { PLAN_TABS } from '@/components/emergency/tabs'
import { companyLocations, grantOf, scopeLocations } from '@/lib/forgeEmergency'
import { listEmergencyNumbers } from '@/lib/forgeEmergencyNumbers'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Emergency numbers' }

const COMPANY = { id: '', name: 'Company-wide' }

/**
 * Field slice F6: the plant emergency numbers the Field app shows at the top of Emergency, with a tap-to-call button.
 * A location's numbers come before the company-wide ones. People with emergency_management.edit keep the numbers for
 * the places in their scope.
 */
const EmergencyNumbersPage = async () => {
  const context = await requireTenantPermission('emergency_management.view')
  const organizationId = context.activeOrganization.id
  const edit = grantOf(context.access, 'emergency_management.edit')

  const [numbers, locations, editLocations] = await Promise.all([
    listEmergencyNumbers(organizationId),
    companyLocations(organizationId),
    edit ? scopeLocations(organizationId, context.user.id, edit) : Promise.resolve([] as string[])
  ])

  // null = company-wide edit: every place; a list = those locations only.
  const editable = (locationId: string | null) => Boolean(edit) && (editLocations === null || (locationId !== null && editLocations.includes(locationId)))
  const places = [COMPANY, ...locations]
  const editablePlaces = places.filter(place => editable(place.id || null))
  const shown = places.filter(place => numbers.some(row => (row.location_id || '') === place.id))

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary flex items-center gap-3 text-3xl font-bold'>
          <TbPhone />
          Emergency numbers
        </h1>
        <p className='text-textSecondary mt-2'>
          The plant emergency line and other numbers people call in an emergency. The Field app shows the main number for the person&apos;s location at the top of
          Emergency, then the location&apos;s other numbers, then the company-wide ones.
        </p>
      </div>
      <EmergencyTabs tabs={PLAN_TABS} current='numbers' label='Emergency plans' />

      {editablePlaces.length ? (
        <Card>
          <CardHeader>
            <CardTitle className='text-base'>Add a number</CardTitle>
            <CardDescription>Mark one number per place as the main number.</CardDescription>
          </CardHeader>
          <CardContent>
            <EmergencyNumberForm id={null} places={editablePlaces} initial={{ locationId: editablePlaces[0].id, label: '', phone: '', isPrimary: false, sortOrder: '' }} />
          </CardContent>
        </Card>
      ) : null}

      {shown.length ? (
        shown.map(place => {
          const rows = numbers.filter(row => (row.location_id || '') === place.id)

          return (
            <Card key={place.id || 'company'} data-emergency-numbers-place={place.name}>
              <CardHeader>
                <CardTitle className='text-base'>{place.name}</CardTitle>
              </CardHeader>
              <CardContent className='flex flex-col gap-4'>
                {rows.map(row =>
                  editable(row.location_id) ? (
                    <EmergencyNumberForm
                      key={row.id + row.phone + row.label + row.is_primary + row.sort_order}
                      id={row.id}
                      places={editablePlaces}
                      initial={{ locationId: row.location_id || '', label: row.label, phone: row.phone, isPrimary: row.is_primary, sortOrder: String(row.sort_order) }}
                    />
                  ) : (
                    <p key={row.id} className='text-sm' data-emergency-number={row.label}>
                      <strong>{row.label}</strong>: {row.phone}
                      {row.is_primary ? ' (main number)' : ''}
                    </p>
                  )
                )}
              </CardContent>
            </Card>
          )
        })
      ) : (
        <Card>
          <CardContent className='text-textSecondary p-6 text-center text-sm'>No emergency numbers yet.</CardContent>
        </Card>
      )}
    </div>
  )
}

export default EmergencyNumbersPage
