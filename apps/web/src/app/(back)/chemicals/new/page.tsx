import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'

import ChemicalForm from '@/components/chemicals/ChemicalForm'
import { chemicalRights, loadChemicalSettings, trainingCourseChoices } from '@/lib/forgeChemicalAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

import { chemicalFormValues } from '../formValues'

export const metadata: Metadata = { title: 'New chemical' }

/** Port slice 22: request a new chemical (chemicals.request, with a reason) or add one (chemicals.manage). */
const NewChemicalPage = async () => {
  const context = await requireTenantPermission('chemicals.view')
  const organizationId = context.activeOrganization.id
  const rights = await chemicalRights(organizationId, context.user.id, context.access)

  if (!rights.request && !rights.manage) redirect('/chemicals/list')
  const [settings, courses] = await Promise.all([loadChemicalSettings(organizationId), trainingCourseChoices(organizationId)])
  const requestOnly = !rights.manage

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <Link href='/chemicals/list' className='text-primary text-sm hover:underline'>
          ← Chemicals
        </Link>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>{requestOnly ? 'Request a chemical' : 'Add a chemical'}</h1>
        <p className='text-textSecondary mt-2'>
          Copy the details from the product&apos;s safety data sheet.{' '}
          {settings.require_approval ? 'The chemical can be stocked once it is approved.' : 'The chemical can be stocked right away.'}
          {settings.require_sds_for_approval ? ' Add the SDS after saving; approval needs one.' : ''}
        </p>
      </div>
      <ChemicalForm mode='new' initial={chemicalFormValues(null)} initialComponents={[]} requestOnly={requestOnly} courses={courses} />
    </div>
  )
}

export default NewChemicalPage
