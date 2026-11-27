import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { WarehouseTabs } from '@/components/warehouse/WarehouseBadges'
import WarehouseSettingsForm from '@/components/warehouse/WarehouseSettingsForm'
import { companyWide, loadWarehouseSettings, warehouseRpc, warehouseTemplates } from '@/lib/forgeWarehouseAccess'
import { warehousePage } from '@/lib/forgeWarehouseServer'

export const metadata: Metadata = { title: 'Warehouse settings' }

/** Port slice 24: inspection intervals, the amber repair window, sprinkler clearances and reminders (company-wide warehouse.manage). */
const WarehouseSettingsPage = async () => {
  const page = await warehousePage()

  if (!companyWide(page.rights.manage)) redirect('/warehouse')
  await warehouseRpc('forge_warehouse_ensure_templates', { p_organization_id: page.organizationId, p_actor_user_id: page.userId })
  const [settings, templates] = await Promise.all([loadWarehouseSettings(page.organizationId), warehouseTemplates(page.organizationId)])

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary text-3xl font-bold'>Warehouse settings</h1>
        <p className='text-textSecondary mt-2'>These apply to every location in the company.</p>
      </div>
      <WarehouseTabs active='settings' canManage />
      <Card>
        <CardContent className='pt-6'>
          <WarehouseSettingsForm initial={settings} />
        </CardContent>
      </Card>
      <Card data-settings-templates>
        <CardHeader>
          <CardTitle className='text-lg'>Walkthrough templates</CardTitle>
        </CardHeader>
        <CardContent className='flex flex-col gap-2 text-sm'>
          <ul className='list-disc pl-5'>
            {templates.map(template => (
              <li key={template.id} data-warehouse-template={template.template_key}>
                {template.name}
                {template.is_active ? '' : ' (inactive)'}
              </li>
            ))}
          </ul>
          <Link href='/inspections/templates' className='text-primary hover:underline'>
            Edit them in Inspections
          </Link>
        </CardContent>
      </Card>
    </div>
  )
}

export default WarehouseSettingsPage
