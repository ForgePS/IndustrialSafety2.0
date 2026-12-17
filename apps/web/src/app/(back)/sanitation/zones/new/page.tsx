import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { ZoneForm } from '@/components/sanitation/SetupForms'
import { SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { companyLocations, locationsIn } from '@/lib/forgeSanitation'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Add a sanitation zone' }

const NewZonePage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await sanitationPage()

  if (!page.rights.manage) redirect('/sanitation/areas')
  const params = await searchParams
  const locations = locationsIn(page.rights.manage, await companyLocations(page.organizationId))
  const locationId = locations.find(location => location.id === params.location)?.id || (locations.length === 1 ? locations[0].id : '')

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Add a zone' />
      <SanitationTabs active='areas' />
      <ZoneForm initial={{ location_id: locationId, code: '', name: '', description: '', sort_order: '0', is_food_contact: false }} locations={locations} />
    </div>
  )
}

export default NewZonePage
