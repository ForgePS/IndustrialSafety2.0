import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { DustForm } from '@/components/sanitation/FieldForms'
import { SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { companyLocations, listAreas, loadInspection, locationsIn, profilesFor, rightsAt } from '@/lib/forgeSanitation'
import { isUuid } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Record dust' }

/** Port slice 30a: record a dust measurement, on its own or for an inspection in progress (?inspection=). */
const NewDustPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await sanitationPage()

  if (!page.rights.inspect) redirect('/sanitation/dust')
  const params = await searchParams
  const inspection = isUuid(params.inspection) ? await loadInspection(page.organizationId, params.inspection as string) : null
  const forInspection = inspection && inspection.status === 'in_progress' && rightsAt(page.rights, inspection.location_id).inspect ? inspection : null

  const [all, areas] = await Promise.all([companyLocations(page.organizationId), listAreas(page.organizationId, page.rights.inspect)])
  const locations = locationsIn(page.rights.inspect, all)
  const profiles = await profilesFor(page.organizationId, locations.map(location => location.id))
  const area = areas.find(item => item.id === (params.area || forInspection?.area_id))
  const locationId = forInspection?.location_id || area?.location_id || (locations.length === 1 ? locations[0].id : '')

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Record dust' description='Measure settled dust depth. A priority housekeeping area over its action level opens a critical finding.' />
      <SanitationTabs active='dust' />
      <DustForm
        initial={{
          location_id: locationId,
          area_id: area?.id || '',
          inspection_id: forInspection?.id || '',
          surface: '',
          measurement_point: '',
          depth: '',
          unit: (locationId && profiles.get(locationId)?.dust_unit) || 'in',
          method: '',
          is_priority: Boolean(area?.is_priority),
          measured_at: '',
          comments: '',
          photos: []
        }}
        locations={locations}
        areas={areas.map(item => ({ id: item.id, name: item.name, location_id: item.location_id, is_priority: item.is_priority }))}
        thresholds={Object.fromEntries([...profiles].map(([id, profile]) => [id, profile.dust_threshold_in]))}
        units={Object.fromEntries([...profiles].map(([id, profile]) => [id, profile.dust_unit]))}
        inspectionLabel={forInspection ? `${forInspection.inspection_number}: ${forInspection.title}` : null}
        doneHref={forInspection ? '/sanitation/inspections/' + forInspection.id : '/sanitation/dust'}
      />
    </div>
  )
}

export default NewDustPage
