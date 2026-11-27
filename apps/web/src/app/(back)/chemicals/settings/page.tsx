import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import ChemicalSettingsForm from '@/components/chemicals/ChemicalSettingsForm'
import ChemicalTabs from '@/components/chemicals/ChemicalTabs'
import { chemicalRights, companyWide, eitherGrant, loadChemicalSettings, loadHazcomCourseId, trainingCourseChoices } from '@/lib/forgeChemicalAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Chemical safety settings' }

/** Port slice 22: company chemical safety settings. Location managers can view; company-wide managers change them. */
const ChemicalSettingsPage = async () => {
  const context = await requireTenantPermission('chemicals.view')
  const organizationId = context.activeOrganization.id
  const rights = await chemicalRights(organizationId, context.user.id, context.access)

  if (!rights.manage) redirect('/chemicals')

  const canEdit = companyWide(rights.manage)
  const [settings, hazcomCourseId, courses] = await Promise.all([loadChemicalSettings(organizationId), loadHazcomCourseId(organizationId), trainingCourseChoices(organizationId)])

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary text-3xl font-bold'>Chemical safety settings</h1>
        <p className='text-textSecondary mt-2'>Approval, SDS review and inventory count intervals, reminders and storage rules for the whole company.</p>
      </div>
      <ChemicalTabs active='settings' canManage canMonitor={Boolean(eitherGrant(rights.approve, rights.manage))} />
      {!canEdit ? (
        <p className='border-warning text-warning rounded-md border p-3 text-sm' data-settings-readonly>
          Only someone who manages chemical safety for the whole company can change these settings.
        </p>
      ) : null}
      <Card>
        <CardHeader>
          <CardTitle>Approvals, reviews and storage</CardTitle>
        </CardHeader>
        <CardContent>
          <ChemicalSettingsForm initial={settings} canEdit={canEdit} hazcomCourseId={hazcomCourseId} courses={courses} />
        </CardContent>
      </Card>
    </div>
  )
}

export default ChemicalSettingsPage
