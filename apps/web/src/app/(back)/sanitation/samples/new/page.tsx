import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { SampleForm } from '@/components/sanitation/ReportForms'
import { SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { companyLocations, listAreas, listZones, locationsIn } from '@/lib/forgeSanitation'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Record a sample' }

/** Port slice 30c: record an environmental sample when it is taken; the result is entered when it comes back. */
const NewSamplePage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await sanitationPage()
  const params = await searchParams
  const grant = page.rights.inspect

  if (!grant) redirect('/sanitation/samples')
  const [all, zones, areas] = await Promise.all([companyLocations(page.organizationId), listZones(page.organizationId, grant), listAreas(page.organizationId, grant)])
  const locations = locationsIn(grant, all)
  const area = areas.find(item => item.id === params.area)

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Record a sample' />
      <SanitationTabs active='samples' />
      <SampleForm
        initial={{
          location_id: area?.location_id || (locations.length === 1 ? locations[0].id : ''),
          zone_id: '',
          area_id: area?.id || '',
          sample_point: '',
          sample_type: 'swab',
          test_name: '',
          laboratory: '',
          lot_batch: '',
          collected_at: '',
          notes: ''
        }}
        locations={locations}
        zones={zones.map(zone => ({ id: zone.id, name: `${zone.code ? zone.code + ': ' : ''}${zone.name}`, location_id: zone.location_id }))}
        areas={areas.map(item => ({ id: item.id, name: item.name, location_id: item.location_id }))}
      />
    </div>
  )
}

export default NewSamplePage
