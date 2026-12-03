import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'

import MachineForm from '@/components/machines/MachineForm'
import { assetsWithoutMachineProfile, companyLocations, companyTimeZone, covers, loadMachineSettings, machineRights } from '@/lib/forgeMachineAccess'
import { todayIn } from '@/lib/forgeMachineRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Add a machine' }

const EMPTY = {
  asset_id: '',
  name: '',
  location_id: '',
  manufacturer: '',
  model: '',
  serial_number: '',
  in_service_date: '',
  machine_type: '',
  energy_sources: [] as string[],
  hazards: [] as string[],
  inspection_interval_days: '',
  operating_instructions: '',
  notes: ''
}

/** Port slice 21: add a machine as new equipment, or set up equipment already in the register as a machine. */
const NewMachinePage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('machines.view')
  const organizationId = context.activeOrganization.id
  const rights = await machineRights(organizationId, context.user.id, context.access)

  if (!rights.manage) redirect('/machines/list')

  const existing = (await searchParams).existing === '1'

  const [locations, assets, timeZone, settings] = await Promise.all([
    companyLocations(organizationId),
    existing ? assetsWithoutMachineProfile(organizationId, rights.manage) : Promise.resolve([]),
    companyTimeZone(organizationId),
    loadMachineSettings(organizationId)
  ])

  const allowed = locations.filter(location => covers(rights.manage, location.id))
  const tab = (active: boolean) => '-mb-px border-b-2 px-3 py-2 text-sm font-medium ' + (active ? 'border-primary text-primary' : 'text-textSecondary hover:text-textPrimary border-transparent')

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <Link href='/machines/list' className='text-primary text-sm hover:underline'>
          ← Machines
        </Link>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>Add a machine</h1>
      </div>
      <nav className='flex gap-1 border-b' aria-label='How to add'>
        <Link href='/machines/new' className={tab(!existing)} aria-current={!existing ? 'page' : undefined}>
          New equipment
        </Link>
        <Link href='/machines/new?existing=1' className={tab(existing)} aria-current={existing ? 'page' : undefined} data-existing-equipment>
          Set up existing equipment as a machine
        </Link>
      </nav>
      <MachineForm
        key={existing ? 'existing' : 'new'}
        mode={existing ? 'existing' : 'new'}
        locations={allowed}
        assets={assets.map(asset => ({ id: asset.id, name: asset.name }))}
        initial={{ ...EMPTY, location_id: allowed.length === 1 ? allowed[0].id : '' }}
        companyDays={settings.periodic_inspection_days}
        today={todayIn(timeZone)}
      />
    </div>
  )
}

export default NewMachinePage
