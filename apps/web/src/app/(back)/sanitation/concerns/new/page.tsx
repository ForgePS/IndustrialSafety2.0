import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { ConcernForm } from '@/components/sanitation/ReportForms'
import { SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { companyLocations, listAreas, locationsIn, viewGrant } from '@/lib/forgeSanitation'
import { CONCERN_TYPES } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Report a sanitation concern' }

/** Port slice 30c: report a concern (?area= from an area page or its QR sticker, ?type= to preselect the kind). */
const NewConcernPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await sanitationPage()
  const params = await searchParams
  const grant = viewGrant({ ...page.rights, view: null })

  if (!grant) redirect('/sanitation/concerns')
  const [all, areas] = await Promise.all([companyLocations(page.organizationId), listAreas(page.organizationId, grant)])
  const locations = locationsIn(grant, all)
  const area = areas.find(item => item.id === params.area)

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Report a sanitation concern' description='The sanitation team at the location is told and follows it up.' />
      <SanitationTabs active='concerns' />
      <ConcernForm
        initial={{
          location_id: area?.location_id || (locations.length === 1 ? locations[0].id : ''),
          area_id: area?.id || '',
          concern_type: Object.keys(CONCERN_TYPES).includes(params.type as string) ? (params.type as string) : 'other',
          description: '',
          photos: []
        }}
        locations={locations}
        areas={areas.map(item => ({ id: item.id, name: item.name, location_id: item.location_id }))}
      />
    </div>
  )
}

export default NewConcernPage
