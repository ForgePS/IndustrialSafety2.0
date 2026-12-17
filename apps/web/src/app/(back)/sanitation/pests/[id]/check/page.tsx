import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { PestCheckForm } from '@/components/sanitation/ReportForms'
import { SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { covers, locationNames } from '@/lib/forgeSanitation'
import { loadPestDevice } from '@/lib/forgeSanitationField'
import { DEVICE_TYPES, isUuid } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Pest check' }

/** Port slice 30c: check one pest device (from its page or its QR sticker). */
const PestCheckPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await sanitationPage()
  const device = isUuid(id) ? await loadPestDevice(page.organizationId, id) : null

  if (!device || device.archived_at || !covers(page.rights.inspect, device.location_id)) notFound()
  const locations = await locationNames(page.organizationId)
  const deviceLabel = [device.device_number, DEVICE_TYPES[device.device_type as keyof typeof DEVICE_TYPES], device.placement, locations.get(device.location_id)].filter(Boolean).join(' · ')

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title={`Check ${device.device_number}`} />
      <SanitationTabs active='pests' />
      <PestCheckForm
        deviceLabel={deviceLabel}
        initial={{
          device_id: device.id,
          location_id: device.location_id,
          area_id: device.area_id || '',
          activity_level: 'none',
          pest_category: device.target_pest,
          species: '',
          number_observed: '',
          evidence: '',
          droppings: false,
          nesting: false,
          entry_point: '',
          product_exposure: false,
          service_performed: '',
          observed_at: '',
          photos: []
        }}
        locations={[]}
        areas={[]}
      />
    </div>
  )
}

export default PestCheckPage
