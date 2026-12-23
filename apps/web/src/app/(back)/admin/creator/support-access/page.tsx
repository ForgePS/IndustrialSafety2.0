import type { Metadata } from 'next'

import SupportStaffConsole from './SupportStaffConsole'
import { requireForgePlatformRole } from '@/lib/forgeCreatorAuth'
import { hasSupportSessionCookie, staffSupportOverview } from '@/lib/forgeSupportAccess'
import { SUPPORT_STAFF_ROLES } from '@/lib/forgeSupportAccessRules'

export const metadata: Metadata = { title: 'Forge Support Access' }

/**
 * Forge staff: companies whose administrators approved support access, a read-only session into one (optionally
 * viewing as one of its members), and requests to companies that haven't.
 */
const SupportAccessConsolePage = async ({ searchParams }: { searchParams: Promise<{ error?: string }> }) => {
  const { user, platformRole } = await requireForgePlatformRole([...SUPPORT_STAFF_ROLES])
  const [overview, cookieSet, params] = await Promise.all([staffSupportOverview(user!.id), hasSupportSessionCookie(), searchParams])

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <p className='text-primary text-sm font-semibold uppercase tracking-wide'>Forge Creator 2.0</p>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>Forge Support Access</h1>
        <p className='text-textSecondary mt-2 max-w-4xl'>
          You can open a company only after one of its administrators approves access. Sessions are read-only, last up to 2 hours,
          and every page you open is listed in the company&apos;s support log.
        </p>
      </div>
      <SupportStaffConsole
        overview={overview}
        error={params.error ? String(params.error).slice(0, 300) : null}
        cookieSet={cookieSet}
        canRevoke={platformRole === 'forge_owner' || platformRole === 'forge_creator'}
      />
    </div>
  )
}

export default SupportAccessConsolePage
