import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { MachineChecklistPanel, MachineSettingsForm } from '@/components/machines/MachineSettingsPanels'
import MachineTabs from '@/components/machines/MachineTabs'
import { loadInspectionItems, loadMachineSettings, machineRights } from '@/lib/forgeMachineAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Machine safety settings' }

/** Port slice 21: company machine safety settings and the inspection checklists. Location managers can view; company managers change. */
const MachineSettingsPage = async () => {
  const context = await requireTenantPermission('machines.view')
  const organizationId = context.activeOrganization.id
  const rights = await machineRights(organizationId, context.user.id, context.access)

  if (!rights.manage) redirect('/machines')

  const canEdit = rights.manage.locations === null
  const [settings, items] = await Promise.all([loadMachineSettings(organizationId), loadInspectionItems(organizationId, { includeArchived: true })])

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary text-3xl font-bold'>Machine safety settings</h1>
        <p className='text-textSecondary mt-2'>Inspection and review intervals, defects, LOTO and the inspection checklists for every machine in the company.</p>
      </div>
      <MachineTabs active='settings' canManage />
      {!canEdit ? (
        <p className='border-warning text-warning rounded-md border p-3 text-sm' data-settings-readonly>
          Only someone who manages machine safety for the whole company can change these settings.
        </p>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Inspections, assessments and defects</CardTitle>
        </CardHeader>
        <CardContent>
          <MachineSettingsForm initial={settings} canEdit={canEdit} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Inspection checklists</CardTitle>
        </CardHeader>
        <CardContent>
          <MachineChecklistPanel items={items.map(item => ({ ...item, builtIn: !item.organization_id }))} canEdit={canEdit} />
        </CardContent>
      </Card>
    </div>
  )
}

export default MachineSettingsPage
