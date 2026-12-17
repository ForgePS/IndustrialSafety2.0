import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { PestDeviceForm } from '@/components/sanitation/ReportForms'
import { SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { companyLocations, listAreas, listZones, locationsIn } from '@/lib/forgeSanitation'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Add a pest device' }

/** Port slice 30c: add a trap, bait station or light trap (sanitation managers). */
const NewPestDevicePage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await sanitationPage()
  const params = await searchParams
  const grant = page.rights.manage

  if (!grant) redirect('/sanitation/pests')
  const [all, zones, areas] = await Promise.all([companyLocations(page.organizationId), listZones(page.organizationId, grant), listAreas(page.organizationId, grant)])
  const locations = locationsIn(grant, all)
  const area = areas.find(item => item.id === params.area)

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Add a pest device' />
      <SanitationTabs active='pests' />
      <PestDeviceForm
        id={null}
        initial={{
          location_id: area?.location_id || (locations.length === 1 ? locations[0].id : ''),
          zone_id: '',
          area_id: area?.id || '',
          device_number: '',
          device_type: 'trap',
          target_pest: 'rodent',
          placement: '',
          vendor: '',
          service_frequency: 'weekly',
          next_check_at: '',
          status: 'active',
          notes: ''
        }}
        locations={locations}
        zones={zones.map(zone => ({ id: zone.id, name: `${zone.code ? zone.code + ': ' : ''}${zone.name}`, location_id: zone.location_id }))}
        areas={areas.map(item => ({ id: item.id, name: item.name, location_id: item.location_id }))}
      />
    </div>
  )
}

export default NewPestDevicePage
