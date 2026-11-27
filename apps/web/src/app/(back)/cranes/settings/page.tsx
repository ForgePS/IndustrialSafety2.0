import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { CraneChecklistPanel, CraneSettingsForm } from '@/components/cranes/CraneSettingsPanels'
import CraneTabs from '@/components/cranes/CraneTabs'
import { craneRights, loadCraneSettings, loadInspectionItems } from '@/lib/forgeCraneAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Crane settings' }

/** Port slice 20: company crane & rigging settings and the inspection checklists. Location managers can view; company managers change. */
const CraneSettingsPage = async () => {
  const context = await requireTenantPermission('cranes.view')
  const organizationId = context.activeOrganization.id
  const rights = await craneRights(organizationId, context.user.id, context.access)

  if (!rights.manage) redirect('/cranes')

  const canEdit = rights.manage.locations === null
  const [settings, items] = await Promise.all([loadCraneSettings(organizationId), loadInspectionItems(organizationId, { includeArchived: true })])

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary text-3xl font-bold'>Crane &amp; rigging settings</h1>
        <p className='text-textSecondary mt-2'>Inspection intervals, defects, lift plan rules and the inspection checklists for every crane in the company.</p>
      </div>
      <CraneTabs active='settings' canManage />
      {!canEdit ? (
        <p className='border-warning text-warning rounded-md border p-3 text-sm' data-settings-readonly>
          Only someone who manages cranes for the whole company can change these settings.
        </p>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Inspections, defects and lift plans</CardTitle>
        </CardHeader>
        <CardContent>
          <CraneSettingsForm initial={settings} canEdit={canEdit} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Inspection checklists</CardTitle>
        </CardHeader>
        <CardContent>
          <CraneChecklistPanel items={items.map(item => ({ ...item, builtIn: !item.organization_id }))} canEdit={canEdit} />
        </CardContent>
      </Card>
    </div>
  )
}

export default CraneSettingsPage
