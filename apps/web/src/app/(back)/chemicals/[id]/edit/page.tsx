import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import ChemicalForm from '@/components/chemicals/ChemicalForm'
import { chemicalRights, companyWide, loadChemical, loadComponents, trainingCourseChoices } from '@/lib/forgeChemicalAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

import { chemicalFormValues, componentRows } from '../../formValues'

export const metadata: Metadata = { title: 'Edit chemical' }

/** Port slice 22: edit a chemical (company-wide chemicals.manage, or the requester while it is requested). */
const EditChemicalPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const context = await requireTenantPermission('chemicals.view')
  const organizationId = context.activeOrganization.id
  const rights = await chemicalRights(organizationId, context.user.id, context.access)
  const chemical = await loadChemical(organizationId, id)

  if (!chemical) notFound()
  const ownRequest = chemical.status === 'requested' && chemical.requested_by === context.user.id && Boolean(rights.request)

  if ((!companyWide(rights.manage) && !ownRequest) || chemical.status === 'discontinued') redirect('/chemicals/' + chemical.id)
  const [components, courses] = await Promise.all([loadComponents(organizationId, chemical.id), trainingCourseChoices(organizationId)])

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <Link href={'/chemicals/' + chemical.id} className='text-primary text-sm hover:underline'>
          ← {chemical.product_name}
        </Link>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>Edit {chemical.product_name}</h1>
      </div>
      <ChemicalForm mode='edit' chemicalId={chemical.id} initial={chemicalFormValues(chemical)} initialComponents={componentRows(components)} requestOnly={!rights.manage} courses={courses} />
    </div>
  )
}

export default EditChemicalPage
