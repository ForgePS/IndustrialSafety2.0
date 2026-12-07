import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import { ReturnForm } from '@/components/supplies/StockForms'
import { personnelChoices } from '@/lib/forgeSupplyAccess'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { stockFormData } from '../formData'

export const metadata: Metadata = { title: 'Return supplies' }

/** Port slice 28: supplies coming back that weren't assigned to anyone. */
const ReturnPage = async () => {
  const page = await supplyPage()

  if (!page.rights.issue) redirect('/supplies')

  const [data, people] = await Promise.all([
    stockFormData(page.organizationId, page.rights, 'issue'),
    personnelChoices(page.organizationId)
  ])

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader title='Return supplies' />
      <ReturnForm
        data={data}
        people={people.map(person => ({
          id: person.id,
          name: person.name,
          employee_number: person.employee_number,
          department_id: person.department_id
        }))}
      />
    </div>
  )
}

export default ReturnPage
