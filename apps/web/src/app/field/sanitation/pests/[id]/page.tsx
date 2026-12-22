import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { FieldNotAllowed, FieldScreenHeader } from '@/components/field/ops/FieldBits'
import { PestCheckForm } from '@/components/sanitation/ReportForms'
import { fieldPage } from '@/lib/forgeField'
import { isFieldId } from '@/lib/forgeFieldOpsRules'
import { covers, locationNames, sanitationRights } from '@/lib/forgeSanitation'
import { loadPestDevice } from '@/lib/forgeSanitationField'
import { DEVICE_TYPES } from '@/lib/forgeSanitationRules'

export const metadata: Metadata = { title: 'Pest check' }

/** Field slice F6: check one pest device with slice 30c's form; needs sanitation.inspect at the device's location. */
const FieldPestCheck = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await fieldPage()
  const { id } = await params

  if (!isFieldId(id) || !session.view.moduleRoutes.has('/sanitation')) notFound()
  const device = await loadPestDevice(session.organizationId, id)

  if (!device || device.archived_at) notFound()
  const rights = await sanitationRights(session.organizationId, session.userId, session.access)

  if (!covers(rights.inspect, device.location_id)) return <FieldNotAllowed title='Pest check'>You don&apos;t have permission to check pest devices at this location.</FieldNotAllowed>

  const locations = await locationNames(session.organizationId)
  const deviceLabel = [device.device_number, DEVICE_TYPES[device.device_type as keyof typeof DEVICE_TYPES], device.placement, locations.get(device.location_id)].filter(Boolean).join(' · ')

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title={`Check ${device.device_number}`} back={{ href: '/field/sanitation', label: 'Sanitation' }} />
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
        doneHref='/field/sanitation?done=pest'
      />
    </div>
  )
}

export default FieldPestCheck
