import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { AreaForm } from '@/components/sanitation/SetupForms'
import { SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { companyLocations, listZones, locationsIn } from '@/lib/forgeSanitation'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Add a sanitation area' }

const NewAreaPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await sanitationPage()

  if (!page.rights.manage) redirect('/sanitation/areas')
  const params = await searchParams
  const [all, zones] = await Promise.all([companyLocations(page.organizationId), listZones(page.organizationId, page.rights.manage)])
  const locations = locationsIn(page.rights.manage, all)
  const locationId = locations.find(location => location.id === params.location)?.id || (locations.length === 1 ? locations[0].id : '')

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Add an area' />
      <SanitationTabs active='areas' />
      <AreaForm
        initial={{ location_id: locationId, zone_id: '', name: '', area_type: 'area', building: '', floor_area: '', is_priority: false, priority_reason: '', notes: '' }}
        locations={locations}
        zones={zones.map(zone => ({ id: zone.id, name: `${zone.code ? zone.code + ': ' : ''}${zone.name}`, location_id: zone.location_id }))}
      />
    </div>
  )
}

export default NewAreaPage
