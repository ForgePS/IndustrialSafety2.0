import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'

import RiggingForm from '@/components/cranes/RiggingForm'
import { companyLocations, companyTimeZone, covers, craneRights } from '@/lib/forgeCraneAccess'
import { todayIn } from '@/lib/forgeCraneRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Add rigging' }

const EMPTY = {
  tag_number: '',
  item_type: '',
  description: '',
  wll_lb: '',
  length_ft: '',
  size: '',
  grade: '',
  manufacturer: '',
  serial_number: '',
  location_id: '',
  in_service_on: '',
  last_inspected_on: '',
  notes: ''
}

/** Port slice 20: add a rigging item to the register. */
const NewRiggingPage = async () => {
  const context = await requireTenantPermission('cranes.view')
  const organizationId = context.activeOrganization.id
  const rights = await craneRights(organizationId, context.user.id, context.access)

  if (!rights.manage) redirect('/cranes/rigging')

  const [locations, timeZone] = await Promise.all([companyLocations(organizationId), companyTimeZone(organizationId)])
  const allowed = locations.filter(location => covers(rights.manage, location.id))
  const canShare = rights.manage.locations === null

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <Link href='/cranes/rigging' className='text-primary text-sm hover:underline'>
          ← Rigging
        </Link>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>Add rigging</h1>
      </div>
      <RiggingForm mode='new' locations={allowed} canShare={canShare} today={todayIn(timeZone)} initial={{ ...EMPTY, location_id: !canShare && allowed.length === 1 ? allowed[0].id : '' }} />
    </div>
  )
}

export default NewRiggingPage
