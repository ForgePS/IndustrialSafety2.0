import type { Metadata } from 'next'

import LotoTabs from '../../LotoTabs'
import LegacyRecordView from '@/components/legacy/LegacyRecordView'
import { legacyGrant } from '@/lib/forgeLegacyAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Lockout from Forge 1.0' }

/** Port slice 46: one of 1.0's lockouts, as it was. */
const LotoRecordPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const context = await requireTenantPermission('loto.view')
  const organizationId = context.activeOrganization.id
  const grant = await legacyGrant('loto', organizationId, context.user.id, context.access)
  const allowed = (key: string) => context.access.effective.some(item => item.permissionKey === key && item.allowed)
  const tabs = <LotoTabs active='lockouts' showSettings={allowed('loto.settings')} showAcknowledgments={allowed('forms.view')} />

  return <LegacyRecordView module='loto' organizationId={organizationId} grant={grant} id={(await params).id} tabs={tabs} />
}

export default LotoRecordPage
