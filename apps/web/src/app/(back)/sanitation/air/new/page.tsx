import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { AirRequestForm } from '@/components/sanitation/CleaningForms'
import { SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { companyLocations, listAreas, locationsIn, viewGrant } from '@/lib/forgeSanitation'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Request compressed air' }

/** Port slice 30b: ask to clean an area with compressed air; a sanitation manager approves it. */
const NewAirPage = async () => {
  const page = await sanitationPage()
  const grant = viewGrant({ ...page.rights, view: null, inspect: null, verify: null })

  if (!grant) redirect('/sanitation/air')
  const [all, areas] = await Promise.all([companyLocations(page.organizationId), listAreas(page.organizationId, grant)])
  const locations = locationsIn(grant, all)

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Request compressed air' description='Vacuum or sweep first where you can. Compressed air needs ignition sources shut down or controlled.' />
      <SanitationTabs active='air' />
      <AirRequestForm
        initial={{
          location_id: locations.length === 1 ? locations[0].id : '',
          area_id: '',
          area_description: '',
          reason: '',
          planned_at: '',
          equipment_status_confirmed: false,
          ignition_sources_addressed: false,
          other_ignition_controlled: false,
          ppe_confirmed: false,
          area_barricaded: false,
          dust_collection_reviewed: false
        }}
        locations={locations}
        areas={areas.map(area => ({ id: area.id, name: area.name, location_id: area.location_id }))}
      />
    </div>
  )
}

export default NewAirPage
