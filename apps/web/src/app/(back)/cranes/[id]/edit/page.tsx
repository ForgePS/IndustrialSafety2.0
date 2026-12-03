import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import CraneForm from '@/components/cranes/CraneForm'
import { companyLocations, companyTimeZone, covers, craneRights, loadCrane, rightsAt } from '@/lib/forgeCraneAccess'
import { todayIn } from '@/lib/forgeCraneRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Edit crane' }

const str = (value: unknown) => (value === null || value === undefined ? '' : String(value))

const decimal = (value: unknown) => (value === null || value === undefined ? '' : String(Number(value)))

/** Port slice 20: edit a crane's descriptive profile and its equipment record. */
const EditCranePage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const context = await requireTenantPermission('cranes.view')
  const organizationId = context.activeOrganization.id
  const rights = await craneRights(organizationId, context.user.id, context.access)
  const crane = await loadCrane(organizationId, rights, id)

  if (!crane) notFound()
  if (!rightsAt(rights, crane.asset.location_id).manage || crane.asset.retired_at) redirect('/cranes/' + crane.id)

  const [locations, timeZone] = await Promise.all([companyLocations(organizationId), companyTimeZone(organizationId)])

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <Link href={'/cranes/' + crane.id} className='text-primary text-sm hover:underline'>
          ← {crane.asset.name}
        </Link>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>Edit {crane.asset.name}</h1>
      </div>
      <CraneForm
        mode='edit'
        craneId={crane.id}
        locations={locations.filter(location => covers(rights.manage, location.id))}
        today={todayIn(timeZone)}
        initial={{
          asset_id: crane.asset_id,
          name: crane.asset.name,
          location_id: str(crane.asset.location_id),
          manufacturer: str(crane.asset.manufacturer),
          model: str(crane.asset.model),
          serial_number: str(crane.asset.serial_number),
          crane_type: crane.crane_type,
          rated_capacity_lb: str(crane.rated_capacity_lb),
          span_ft: decimal(crane.span_ft),
          max_radius_ft: decimal(crane.max_radius_ft),
          boom_length_ft: decimal(crane.boom_length_ft),
          lift_height_ft: decimal(crane.lift_height_ft),
          control_type: str(crane.control_type),
          load_tested_on: str(crane.load_tested_on),
          periodic_inspected_on: str(crane.periodic_inspected_on),
          notes: str(crane.notes)
        }}
      />
    </div>
  )
}

export default EditCranePage
