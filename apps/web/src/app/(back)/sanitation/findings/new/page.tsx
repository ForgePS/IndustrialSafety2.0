import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { FindingForm } from '@/components/sanitation/SetupForms'
import { SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { companyLocations, listAreas, locationsIn } from '@/lib/forgeSanitation'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Record a sanitation finding' }

/** Port slice 30a: a finding seen outside an inspection (inspect at the location). */
const NewFindingPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await sanitationPage()

  if (!page.rights.inspect) redirect('/sanitation/findings')
  const params = await searchParams
  const [all, areas] = await Promise.all([companyLocations(page.organizationId), listAreas(page.organizationId, page.rights.inspect)])
  const locations = locationsIn(page.rights.inspect, all)
  const area = areas.find(item => item.id === params.area)

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Record a finding' />
      <SanitationTabs active='findings' />
      <FindingForm
        initial={{
          location_id: area?.location_id || (locations.length === 1 ? locations[0].id : ''),
          area_id: area?.id || '',
          category: '',
          title: '',
          description: '',
          severity: 'minor',
          regulation: '',
          stop_work: false,
          product_hold: false
        }}
        locations={locations}
        areas={areas.map(item => ({ id: item.id, name: item.name, location_id: item.location_id }))}
      />
    </div>
  )
}

export default NewFindingPage
