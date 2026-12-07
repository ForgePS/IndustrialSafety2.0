import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { CategoriesEditor, SupplySettingsForm } from '@/components/supplies/SupplyActionButtons'
import { SupplyHeader, SupplyTabs } from '@/components/supplies/SupplyBadges'
import { listCategories, loadSupplySettings } from '@/lib/forgeSupplyAccess'
import { supplyPage } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'Safety Supplies settings' }

/** Port slice 28: company-wide Safety Supplies settings and categories (company-wide supplies managers). */
const SupplySettingsPage = async () => {
  const page = await supplyPage()

  if (!page.canCatalog) redirect('/supplies')

  const [settings, categories] = await Promise.all([
    loadSupplySettings(page.organizationId),
    listCategories(page.organizationId)
  ])

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader title='Settings' />
      <SupplyTabs active='settings' canManage />
      <Card>
        <CardHeader>
          <CardTitle className='text-lg'>Issuing and stock</CardTitle>
        </CardHeader>
        <CardContent>
          <SupplySettingsForm initial={settings} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className='text-lg'>Categories</CardTitle>
        </CardHeader>
        <CardContent>
          <CategoriesEditor categories={categories} />
        </CardContent>
      </Card>
    </div>
  )
}

export default SupplySettingsPage
