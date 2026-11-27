import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import RiggingForm from '@/components/cranes/RiggingForm'
import { companyLocations, companyTimeZone, covers, craneRights, loadRigging, riggingRightsAt } from '@/lib/forgeCraneAccess'
import { todayIn } from '@/lib/forgeCraneRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Edit rigging' }

const str = (value: unknown) => (value === null || value === undefined ? '' : String(value))

/** Port slice 20: edit a rigging item's descriptive fields (status and inspection date move only through the workflow). */
const EditRiggingPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const context = await requireTenantPermission('cranes.view')
  const organizationId = context.activeOrganization.id
  const rights = await craneRights(organizationId, context.user.id, context.access)
  const item = await loadRigging(organizationId, rights, id)

  if (!item) notFound()
  if (!riggingRightsAt(rights, item.location_id).manage || item.status === 'destroyed') redirect('/cranes/rigging/' + item.id)

  const [locations, timeZone] = await Promise.all([companyLocations(organizationId), companyTimeZone(organizationId)])

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <Link href={'/cranes/rigging/' + item.id} className='text-primary text-sm hover:underline'>
          ← {item.tag_number}
        </Link>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>Edit {item.tag_number}</h1>
      </div>
      <RiggingForm
        mode='edit'
        riggingId={item.id}
        locations={locations.filter(location => covers(rights.manage, location.id))}
        canShare={Boolean(rights.manage) && rights.manage!.locations === null}
        today={todayIn(timeZone)}
        initial={{
          tag_number: item.tag_number,
          item_type: item.item_type,
          description: str(item.description),
          wll_lb: str(item.wll_lb),
          length_ft: str(item.length_ft),
          size: str(item.size),
          grade: str(item.grade),
          manufacturer: str(item.manufacturer),
          serial_number: str(item.serial_number),
          location_id: str(item.location_id),
          in_service_on: str(item.in_service_on),
          last_inspected_on: str(item.last_inspected_on),
          notes: str(item.notes)
        }}
      />
    </div>
  )
}

export default EditRiggingPage
