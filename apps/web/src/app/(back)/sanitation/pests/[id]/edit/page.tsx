import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { PestDeviceForm } from '@/components/sanitation/ReportForms'
import { SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { covers, listAreas, listZones } from '@/lib/forgeSanitation'
import { loadPestDevice } from '@/lib/forgeSanitationField'
import { isUuid } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Edit pest device' }

const EditPestDevicePage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await sanitationPage()
  const device = isUuid(id) ? await loadPestDevice(page.organizationId, id) : null

  if (!device || device.archived_at || !covers(page.rights.manage, device.location_id)) notFound()
  const [zones, areas] = await Promise.all([listZones(page.organizationId, page.rights.manage), listAreas(page.organizationId, page.rights.manage)])

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title={`Edit ${device.device_number}`} />
      <SanitationTabs active='pests' />
      <PestDeviceForm
        id={device.id}
        initial={{
          location_id: device.location_id,
          zone_id: device.zone_id || '',
          area_id: device.area_id || '',
          device_number: device.device_number,
          device_type: device.device_type,
          target_pest: device.target_pest,
          placement: device.placement || '',
          vendor: device.vendor || '',
          service_frequency: device.service_frequency,
          next_check_at: device.next_check_at || '',
          status: device.status,
          notes: device.notes || ''
        }}
        locations={[]}
        zones={zones.map(zone => ({ id: zone.id, name: `${zone.code ? zone.code + ': ' : ''}${zone.name}`, location_id: zone.location_id }))}
        areas={areas.map(item => ({ id: item.id, name: item.name, location_id: item.location_id }))}
      />
    </div>
  )
}

export default EditPestDevicePage
