import type { Metadata } from 'next'

import EmergencyTabs from '@/components/emergency/EmergencyTabs'
import LegacyRecordView from '@/components/legacy/LegacyRecordView'
import { processSafetyTabs } from '@/components/process-safety/tabs'
import { legacyGrant } from '@/lib/forgeLegacyAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Process safety record from Forge 1.0' }

/** Port slice 45: one 1.0 record, as it was. */
const ProcessSafetyRecordPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const context = await requireTenantPermission('process_safety.view')
  const organizationId = context.activeOrganization.id
  const grant = await legacyGrant('process_safety', organizationId, context.user.id, context.access)

  return (
    <LegacyRecordView
      module='process_safety'
      organizationId={organizationId}
      grant={grant}
      id={(await params).id}
      tabs={<EmergencyTabs tabs={processSafetyTabs} current='records' label='Process Safety' />}
    />
  )
}

export default ProcessSafetyRecordPage
