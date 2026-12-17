import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { ArchiveButton } from '@/components/sanitation/SanitationButtons'
import { ZoneForm } from '@/components/sanitation/SetupForms'
import { SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { companyLocations, covers, loadZone } from '@/lib/forgeSanitation'
import { isUuid } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Edit sanitation zone' }

const EditZonePage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await sanitationPage()
  const zone = isUuid(id) ? await loadZone(page.organizationId, id) : null

  if (!zone || zone.archived_at || !covers(page.rights.manage, zone.location_id)) notFound()
  const locations = await companyLocations(page.organizationId)

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title={'Edit ' + zone.name}>
        <ArchiveButton kind='zone' id={zone.id} name={zone.name} redirectTo='/sanitation/areas' />
      </SanitationHeader>
      <SanitationTabs active='areas' />
      <ZoneForm
        zoneId={zone.id}
        initial={{
          location_id: zone.location_id,
          code: zone.code || '',
          name: zone.name,
          description: zone.description || '',
          sort_order: String(zone.sort_order),
          is_food_contact: zone.is_food_contact
        }}
        locations={locations.filter(location => location.id === zone.location_id)}
      />
    </div>
  )
}

export default EditZonePage
