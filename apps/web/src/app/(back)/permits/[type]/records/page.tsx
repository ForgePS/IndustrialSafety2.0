import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import LegacyRecordsList from '@/components/legacy/LegacyRecordsList'
import PermitTabs from '@/components/permits/PermitTabs'
import { legacyGrant } from '@/lib/forgeLegacyAccess'
import { permitRights } from '@/lib/forgePermitAccess'
import { permitTypeFromSlug } from '@/lib/forgePermitRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'High-risk work records from Forge 1.0' }

/** Port slice 45: 1.0's hot work, confined space, heights or electrical records, to read. */
const PermitRecordsPage = async ({ params, searchParams }: { params: Promise<{ type: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const { type: slug } = await params
  const type = permitTypeFromSlug(slug)

  if (!type) notFound()

  const context = await requireTenantPermission('permits.view')
  const organizationId = context.activeOrganization.id
  const grant = await legacyGrant(type, organizationId, context.user.id, context.access)
  const rights = await permitRights(organizationId, context.user.id, context.access)

  return (
    <LegacyRecordsList
      module={type}
      organizationId={organizationId}
      grant={grant}
      searchParams={await searchParams}
      tabs={<PermitTabs active={slug} canManage={Boolean(rights.manage)} />}
    />
  )
}

export default PermitRecordsPage
