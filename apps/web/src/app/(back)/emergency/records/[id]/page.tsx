import type { Metadata } from 'next'

import EmergencyTabs from '@/components/emergency/EmergencyTabs'
import { PLAN_TABS } from '@/components/emergency/tabs'
import LegacyRecordView from '@/components/legacy/LegacyRecordView'
import { legacyGrant } from '@/lib/forgeLegacyAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Emergency response record from Forge 1.0' }

/** Port slice 45: one 1.0 record, as it was. */
const EmergencyResponseRecordPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const context = await requireTenantPermission('emergency_management.view')
  const organizationId = context.activeOrganization.id
  const grant = await legacyGrant('emergency_response', organizationId, context.user.id, context.access)

  return (
    <LegacyRecordView
      module='emergency_response'
      organizationId={organizationId}
      grant={grant}
      id={(await params).id}
      tabs={<EmergencyTabs tabs={PLAN_TABS} current='records' label='Emergency plans' />}
    />
  )
}

export default EmergencyResponseRecordPage
