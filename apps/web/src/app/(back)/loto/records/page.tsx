import type { Metadata } from 'next'

import LotoTabs from '../LotoTabs'
import LegacyRecordsList from '@/components/legacy/LegacyRecordsList'
import { legacyGrant } from '@/lib/forgeLegacyAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Lockouts from Forge 1.0' }

/** Port slice 46: 1.0's lockouts, to read. */
const LotoRecordsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('loto.view')
  const organizationId = context.activeOrganization.id
  const grant = await legacyGrant('loto', organizationId, context.user.id, context.access)
  const allowed = (key: string) => context.access.effective.some(item => item.permissionKey === key && item.allowed)
  const tabs = <LotoTabs active='lockouts' showSettings={allowed('loto.settings')} showAcknowledgments={allowed('forms.view')} />

  return <LegacyRecordsList module='loto' organizationId={organizationId} grant={grant} searchParams={await searchParams} tabs={tabs} />
}

export default LotoRecordsPage
