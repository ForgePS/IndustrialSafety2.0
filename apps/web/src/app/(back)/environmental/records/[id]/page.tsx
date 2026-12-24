import type { Metadata } from 'next'

import EmergencyTabs from '@/components/emergency/EmergencyTabs'
import { environmentalTabs } from '@/components/environmental/fields'
import LegacyRecordView from '@/components/legacy/LegacyRecordView'
import { legacyGrant } from '@/lib/forgeLegacyAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Environmental record from Forge 1.0' }

/** Port slice 45: one 1.0 record, as it was. */
const EnvironmentalRecordPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const context = await requireTenantPermission('environmental.view')
  const organizationId = context.activeOrganization.id
  const grant = await legacyGrant('environmental', organizationId, context.user.id, context.access)

  return (
    <LegacyRecordView
      module='environmental'
      organizationId={organizationId}
      grant={grant}
      id={(await params).id}
      tabs={<EmergencyTabs tabs={environmentalTabs} current='records' label='Environmental Safety' />}
    />
  )
}

export default EnvironmentalRecordPage
