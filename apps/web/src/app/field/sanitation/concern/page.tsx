import type { Metadata } from 'next'

import { FieldNotAllowed, FieldScreenHeader } from '@/components/field/ops/FieldBits'
import { ConcernForm } from '@/components/sanitation/ReportForms'
import { fieldPlace } from '@/lib/forgeFieldOpsRules'
import { fieldPage } from '@/lib/forgeField'
import { companyLocations, listAreas, locationsIn, sanitationRights, viewGrant } from '@/lib/forgeSanitation'
import { CONCERN_TYPES } from '@/lib/forgeSanitationRules'

export const metadata: Metadata = { title: 'Report a sanitation concern' }

/** Field slice F6: report a sanitation concern with slice 30c's form (?area=, ?type=). The chosen location is filled in. */
const FieldConcern = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const session = await fieldPage()
  const rights = session.view.moduleRoutes.has('/sanitation') && session.view.permissions.has('sanitation.view') ? await sanitationRights(session.organizationId, session.userId, session.access) : null
  const grant = rights ? viewGrant({ ...rights, view: null }) : null

  if (!grant) return <FieldNotAllowed title='Report a concern'>You don&apos;t have permission to report sanitation concerns.</FieldNotAllowed>

  const params = await searchParams
  const [all, areas] = await Promise.all([companyLocations(session.organizationId), listAreas(session.organizationId, grant)])
  const locations = locationsIn(grant, all)
  const area = areas.find(item => item.id === params.area)
  const place = fieldPlace(session.locationId, session.locations)
  const chosen = place && locations.some(location => location.id === place) ? place : null

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title='Report a concern' back={{ href: '/field/sanitation', label: 'Sanitation' }} description='The sanitation team at the location is told and follows it up.' />
      <ConcernForm
        initial={{
          location_id: area?.location_id || chosen || (locations.length === 1 ? locations[0].id : ''),
          area_id: area?.id || '',
          concern_type: Object.keys(CONCERN_TYPES).includes(params.type as string) ? (params.type as string) : 'other',
          description: '',
          photos: []
        }}
        locations={locations}
        areas={areas.map(item => ({ id: item.id, name: item.name, location_id: item.location_id }))}
        doneHref='/field/sanitation?done=concern&id='
      />
    </div>
  )
}

export default FieldConcern
