import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { ArchiveButton } from '@/components/sanitation/SanitationButtons'
import { AreaForm } from '@/components/sanitation/SetupForms'
import { SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { companyLocations, covers, listZones, loadArea } from '@/lib/forgeSanitation'
import { isUuid } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Edit sanitation area' }

const EditAreaPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await sanitationPage()
  const area = isUuid(id) ? await loadArea(page.organizationId, id) : null

  if (!area || area.archived_at || !covers(page.rights.manage, area.location_id)) notFound()
  const [locations, zones] = await Promise.all([companyLocations(page.organizationId), listZones(page.organizationId, page.rights.manage)])

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title={'Edit ' + area.name}>
        <ArchiveButton kind='area' id={area.id} name={area.name} redirectTo='/sanitation/areas' />
      </SanitationHeader>
      <SanitationTabs active='areas' />
      <AreaForm
        areaId={area.id}
        initial={{
          location_id: area.location_id,
          zone_id: area.zone_id || '',
          name: area.name,
          area_type: area.area_type,
          building: area.building || '',
          floor_area: area.floor_area || '',
          is_priority: area.is_priority,
          priority_reason: area.priority_reason || '',
          notes: area.notes || ''
        }}
        locations={locations.filter(location => location.id === area.location_id)}
        zones={zones.map(zone => ({ id: zone.id, name: `${zone.code ? zone.code + ': ' : ''}${zone.name}`, location_id: zone.location_id }))}
      />
    </div>
  )
}

export default EditAreaPage
