import type { Metadata } from 'next'

import { FieldNotAllowed, FieldScreenHeader } from '@/components/field/ops/FieldBits'
import { SpillForm } from '@/components/sanitation/ReportForms'
import { fieldPlace } from '@/lib/forgeFieldOpsRules'
import { fieldPage } from '@/lib/forgeField'
import { companyLocations, listAreas, locationsIn, sanitationRights, viewGrant } from '@/lib/forgeSanitation'
import { assetChoices } from '@/lib/forgeSanitationCleaning'

export const metadata: Metadata = { title: 'Report a spill' }

/** Field slice F6: report a spill with slice 30c's form (?area= from an area). The chosen location is filled in. */
const FieldSpill = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const session = await fieldPage()
  const rights = session.view.moduleRoutes.has('/sanitation') && session.view.permissions.has('sanitation.view') ? await sanitationRights(session.organizationId, session.userId, session.access) : null
  const grant = rights ? viewGrant({ ...rights, view: null }) : null

  if (!grant) return <FieldNotAllowed title='Report a spill'>You don&apos;t have permission to report spills.</FieldNotAllowed>

  const params = await searchParams
  const [all, areas, assets] = await Promise.all([companyLocations(session.organizationId), listAreas(session.organizationId, grant), assetChoices(session.organizationId)])
  const locations = locationsIn(grant, all)
  const area = areas.find(item => item.id === params.area)
  const place = fieldPlace(session.locationId, session.locations)
  const chosen = place && locations.some(location => location.id === place) ? place : null

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title='Report a spill' back={{ href: '/field/sanitation', label: 'Sanitation' }} description='Managers at the location are told straight away.' />
      <SpillForm
        initial={{
          location_id: area?.location_id || chosen || (locations.length === 1 ? locations[0].id : ''),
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
        doneHref='/field/sanitation?done=spill&id='
      />
    </div>
  )
}

export default FieldSpill
