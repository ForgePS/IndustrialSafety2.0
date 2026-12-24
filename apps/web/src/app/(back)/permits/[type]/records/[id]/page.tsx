import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import LegacyRecordView from '@/components/legacy/LegacyRecordView'
import PermitTabs from '@/components/permits/PermitTabs'
import { legacyGrant } from '@/lib/forgeLegacyAccess'
import { permitRights } from '@/lib/forgePermitAccess'
import { permitTypeFromSlug } from '@/lib/forgePermitRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'High-risk work record from Forge 1.0' }

/** Port slice 45: one 1.0 hot work, confined space, heights or electrical record, as it was. */
const PermitRecordPage = async ({ params }: { params: Promise<{ type: string; id: string }> }) => {
  const { type: slug, id } = await params
  const type = permitTypeFromSlug(slug)

  if (!type) notFound()

  const context = await requireTenantPermission('permits.view')
  const organizationId = context.activeOrganization.id
  const grant = await legacyGrant(type, organizationId, context.user.id, context.access)
  const rights = await permitRights(organizationId, context.user.id, context.access)

  return (
    <LegacyRecordView
      module={type}
      organizationId={organizationId}
      grant={grant}
      id={id}
      tabs={<PermitTabs active={slug} canManage={Boolean(rights.manage)} />}
    />
  )
}

export default PermitRecordPage
