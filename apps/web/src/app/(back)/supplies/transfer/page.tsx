import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import { TransferForm } from '@/components/supplies/StockForms'
import { departmentChoices } from '@/lib/forgeSupplyAccess'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { stockFormData } from '../formData'

export const metadata: Metadata = { title: 'Move supplies' }

/** Port slice 28: move stock between supply rooms. Lots keep their number and expiry; only the quantity sent moves. */
const TransferPage = async ({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) => {
  const params = await searchParams
  const page = await supplyPage()

  if (!page.rights.stock) redirect('/supplies')

  const [data, departments] = await Promise.all([
    stockFormData(page.organizationId, page.rights, 'stock'),
    departmentChoices(page.organizationId)
  ])

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title='Move stock'
        description='Move supplies from one supply room to another, for example to restock a truck or a job site.'
      />
      <TransferForm
        data={data}
        departments={departments}
        initialFromId={typeof params.from === 'string' ? params.from : undefined}
      />
    </div>
  )
}

export default TransferPage
