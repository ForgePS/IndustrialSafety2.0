import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { PestCheckForm } from '@/components/sanitation/ReportForms'
import { SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { companyLocations, listAreas, locationsIn } from '@/lib/forgeSanitation'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Record pest activity' }

/** Port slice 30c: pest activity seen away from a device (?area= preselects the area). */
const PestSightingPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await sanitationPage()
  const params = await searchParams
  const grant = page.rights.inspect

  if (!grant) redirect('/sanitation/pests')
  const [all, areas] = await Promise.all([companyLocations(page.organizationId), listAreas(page.organizationId, grant)])
  const locations = locationsIn(grant, all)
  const area = areas.find(item => item.id === params.area)

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Record pest activity' description='Moderate activity opens a minor finding; high activity or nesting a major one; product exposure a critical one.' />
      <SanitationTabs active='pests' />
      <PestCheckForm
        deviceLabel={null}
        initial={{
          device_id: '',
          location_id: area?.location_id || (locations.length === 1 ? locations[0].id : ''),
          area_id: area?.id || '',
          activity_level: 'low',
          pest_category: '',
          species: '',
          number_observed: '',
          evidence: '',
          droppings: false,
          nesting: false,
          entry_point: '',
          product_exposure: false,
          service_performed: '',
          observed_at: '',
          photos: []
        }}
        locations={locations}
        areas={areas.map(item => ({ id: item.id, name: item.name, location_id: item.location_id }))}
      />
    </div>
  )
}

export default PestSightingPage
