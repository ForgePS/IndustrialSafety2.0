import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'

import ContainerForm from '@/components/chemicals/ContainerForm'
import { chemicalRights } from '@/lib/forgeChemicalAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

import { containerFormData } from '../containerFormData'
import { containerFormValues } from '../../formValues'

export const metadata: Metadata = { title: 'Add container' }

/** Port slice 22: add a container at a location the person keeps the inventory for (chemicals.inventory or manage). */
const NewContainerPage = async ({ searchParams }: { searchParams: Promise<{ chemical?: string; location?: string }> }) => {
  const { chemical, location } = await searchParams
  const context = await requireTenantPermission('chemicals.view')
  const organizationId = context.activeOrganization.id
  const rights = await chemicalRights(organizationId, context.user.id, context.access)
  const data = await containerFormData(organizationId, rights)

  if (!data.keeper || !data.locations.length) redirect('/chemicals/inventory')
  const locationId = data.locations.some(item => item.id === location) ? location : data.locations.length === 1 ? data.locations[0].id : ''

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <Link href='/chemicals/inventory' className='text-primary text-sm hover:underline'>
          ← Inventory
        </Link>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>Add a container</h1>
        <p className='text-textSecondary mt-2'>Record where it is stored. Incompatible storage and flammable liquid limits are checked for the area.</p>
      </div>
      <ContainerForm
        initial={containerFormValues(null, { chemicalId: data.chemicals.some(item => item.id === chemical) ? chemical : '', locationId, today: data.today })}
        chemicals={data.chemicals}
        locations={data.locations}
        existing={data.existing}
        requireApproval={data.settings.require_approval}
        blockStorageProblems={data.settings.block_storage_problems}
        today={data.today}
      />
    </div>
  )
}

export default NewContainerPage
