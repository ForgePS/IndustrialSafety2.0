import type { Metadata } from 'next'

import ChemicalTabs from '@/components/chemicals/ChemicalTabs'
import LegacyRecordView from '@/components/legacy/LegacyRecordView'
import { chemicalRights } from '@/lib/forgeChemicalAccess'
import { legacyGrant } from '@/lib/forgeLegacyAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Chemical record from Forge 1.0' }

/** Port slice 45: one 1.0 record, as it was. */
const ChemicalRecordPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const context = await requireTenantPermission('chemicals.view')
  const organizationId = context.activeOrganization.id
  const grant = await legacyGrant('chemicals', organizationId, context.user.id, context.access)
  const rights = await chemicalRights(organizationId, context.user.id, context.access)

  return (
    <LegacyRecordView
      module='chemicals'
      organizationId={organizationId}
      grant={grant}
      id={(await params).id}
      tabs={<ChemicalTabs active='records' canManage={Boolean(rights.manage)} canMonitor={Boolean(rights.approve || rights.manage)} />}
    />
  )
}

export default ChemicalRecordPage
