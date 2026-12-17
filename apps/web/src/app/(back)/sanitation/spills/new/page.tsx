import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { SpillForm } from '@/components/sanitation/ReportForms'
import { SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { companyLocations, listAreas, locationsIn, viewGrant } from '@/lib/forgeSanitation'
import { assetChoices } from '@/lib/forgeSanitationCleaning'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Report a spill' }

/** Port slice 30c: report a spill (?area= from an area page or its QR sticker). */
const NewSpillPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await sanitationPage()
  const params = await searchParams
  const grant = viewGrant({ ...page.rights, view: null })

  if (!grant) redirect('/sanitation/spills')
  const [all, areas, assets] = await Promise.all([companyLocations(page.organizationId), listAreas(page.organizationId, grant), assetChoices(page.organizationId)])
  const locations = locationsIn(grant, all)
  const area = areas.find(item => item.id === params.area)

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Report a spill' description='Managers at the location are told straight away.' />
      <SanitationTabs active='spills' />
      <SpillForm
        initial={{
          location_id: area?.location_id || (locations.length === 1 ? locations[0].id : ''),
          area_id: area?.id || '',
          asset_id: '',
          exact_location: '',
          product: '',
          estimated_quantity: '',
          cause: '',
          slip_fall_hazard: false,
          dust_hazard: false,
          contamination_concern: false,
          pest_concern: false,
          production_impact: '',
          photos: []
        }}
        locations={locations}
        areas={areas.map(item => ({ id: item.id, name: item.name, location_id: item.location_id }))}
        assets={assets.filter(asset => !asset.location_id || locations.some(location => location.id === asset.location_id))}
      />
    </div>
  )
}

export default NewSpillPage
