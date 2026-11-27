import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'

import CraneForm from '@/components/cranes/CraneForm'
import { assetsWithoutCraneProfile, companyLocations, companyTimeZone, covers, craneRights } from '@/lib/forgeCraneAccess'
import { todayIn } from '@/lib/forgeCraneRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Add a crane' }

const EMPTY = {
  asset_id: '',
  name: '',
  location_id: '',
  manufacturer: '',
  model: '',
  serial_number: '',
  crane_type: '',
  rated_capacity_lb: '',
  span_ft: '',
  max_radius_ft: '',
  boom_length_ft: '',
  lift_height_ft: '',
  control_type: '',
  load_tested_on: '',
  periodic_inspected_on: '',
  notes: ''
}

/** Port slice 20: add a crane as new equipment, or set up equipment already in the register as a crane. */
const NewCranePage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('cranes.view')
  const organizationId = context.activeOrganization.id
  const rights = await craneRights(organizationId, context.user.id, context.access)

  if (!rights.manage) redirect('/cranes/list')

  const existing = (await searchParams).existing === '1'

  const [locations, assets, timeZone] = await Promise.all([
    companyLocations(organizationId),
    existing ? assetsWithoutCraneProfile(organizationId, rights.manage) : Promise.resolve([]),
    companyTimeZone(organizationId)
  ])

  const allowed = locations.filter(location => covers(rights.manage, location.id))
  const tab = (active: boolean) => '-mb-px border-b-2 px-3 py-2 text-sm font-medium ' + (active ? 'border-primary text-primary' : 'text-textSecondary hover:text-textPrimary border-transparent')

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <Link href='/cranes/list' className='text-primary text-sm hover:underline'>
          ← Cranes
        </Link>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>Add a crane</h1>
      </div>
      <nav className='flex gap-1 border-b' aria-label='How to add'>
        <Link href='/cranes/new' className={tab(!existing)} aria-current={!existing ? 'page' : undefined}>
          New equipment
        </Link>
        <Link href='/cranes/new?existing=1' className={tab(existing)} aria-current={existing ? 'page' : undefined} data-existing-equipment>
          Set up existing equipment as a crane
        </Link>
      </nav>
      <CraneForm
        key={existing ? 'existing' : 'new'}
        mode={existing ? 'existing' : 'new'}
        locations={allowed}
        assets={assets.map(asset => ({ id: asset.id, name: asset.name }))}
        initial={{ ...EMPTY, location_id: allowed.length === 1 ? allowed[0].id : '' }}
        today={todayIn(timeZone)}
      />
    </div>
  )
}

export default NewCranePage
