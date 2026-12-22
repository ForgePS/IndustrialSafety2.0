import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import SupportAccessManager from './SupportAccessManager'
import { companySupportOverview } from '@/lib/forgeSupportAccess'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Forge Support Access' }

/** Company administrators: whether Forge staff may look inside the company, for how long, and what they did. */
const CompanySupportAccessPage = async () => {
  const context = await requireTenantPermission('tenant.users.view')

  if (context.supportSession) redirect('/dashboard')

  const canManage = context.access.effective.some(item => item.permissionKey === 'tenant.users.manage' && item.allowed)
  const overview = await companySupportOverview(context.activeOrganization.id)

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <p className='text-primary text-sm font-semibold uppercase tracking-wide'>{context.activeOrganization.name}</p>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>Forge Support Access</h1>
        <p className='text-textSecondary mt-2 max-w-4xl'>
          Forge Support can look inside your company only while you allow it. Access is read-only, ends on its own, and you can
          revoke it at any time. Everything support opens is listed below.
        </p>
      </div>
      <SupportAccessManager overview={overview} canManage={canManage} />
    </div>
  )
}

export default CompanySupportAccessPage
