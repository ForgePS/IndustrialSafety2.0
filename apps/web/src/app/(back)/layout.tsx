// React Imports
import { Suspense, type ReactNode } from 'react'

// Next Imports
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import type { Metadata } from 'next'

// Third-party Imports
import { SidebarProvider } from '@repo/ui/components/ui/sidebar'
import VerticalLayout from '@repo/ui/layouts/VerticalLayout'

import { currentUser } from '@/lib/platform/identity'

// Component Imports
import Sidebar from '@components/layout/vertical/Sidebar'
import Header from '@components/layout/vertical/Header'
import CompanyGuard from '@components/layout/CompanyGuard'

// Config Imports
import appConfig from '@configs/appConfig'

// Lib Imports
import { getForgePlatformRole } from '@/lib/forgeCreatorAuth'
import { getTenantContext } from '@/lib/forgeTenantContext'
import { companyLogoPathsFor } from '@/lib/forgeCompanyLogo'
import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { getEffectiveExperience } from '@/lib/forgeExperience'
import { getHelpdeskStaffAccess } from '@/lib/forgeHelpdeskAccess'
import { getForgeAiHeaderState } from '@/lib/forgeAiHeader'
import { MSG_KEYS } from '@/lib/forgeMessagingAccess'
import { hasFieldAccess } from '@/lib/forgeField'
import { messagesHeaderState } from '@/lib/forgeMessagingServer'
import NavigationProgress from '@components/layout/NavigationProgress'
import SupportSessionBanner from '@components/forge-support/SupportSessionBanner'

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: {
      template: `%s | ${appConfig.appName}`,
      default: appConfig.appName
    }
  }
}

const AdminLayout = async ({ children }: { children: ReactNode }) => {
  const cookieStore = await cookies()
  const sidebarCookie = cookieStore.get('is-sidebar-open')

  const user = await currentUser()

  if (!user) redirect('/auth/login')

  const roles = user.user_metadata?.roles
  const permissions = user.user_metadata?.permissions
  const forgePlatformRole = await getForgePlatformRole(user.id)
  const tenantContext = await getTenantContext()
  const helpdeskStaff = forgePlatformRole ? await getHelpdeskStaffAccess() : null

  // The sidebar shows the company's logo. Its stored file name changes on every upload, so it doubles as a cache key.
  const companyLogos = tenantContext.activeOrganization ? await companyLogoPathsFor(tenantContext.activeOrganization.id) : null
  const logoVersion = (path: string) => encodeURIComponent(path.split('/').pop() || '')
  const companyLogoSrc = companyLogos?.main ? `/company/logo?v=${logoVersion(companyLogos.main)}` : null
  const companyLogoDarkSrc = companyLogos?.dark ? `/company/logo?variant=dark&v=${logoVersion(companyLogos.dark)}` : null

  const tenantNavigation =
    tenantContext.user && tenantContext.activeOrganization
      ? await getEffectiveExperience({
          organizationId: tenantContext.activeOrganization.id,
          userId: tenantContext.user.id,
          types: ['menu']
        })
      : []

  let forgeAi: Awaited<ReturnType<typeof getForgeAiHeaderState>> = null
  let unreadMessages: number | null = null
  let fieldApp = false

  if (tenantContext.user && tenantContext.activeOrganization) {
    // Both need the person's access, so it is loaded once.
    const organizationId = tenantContext.activeOrganization.id
    const userId = tenantContext.user.id
    const access = await getEffectiveTenantAccess({ organizationId, userId })

    const canMessage = access.effective.some(item => item.permissionKey === MSG_KEYS.use && item.allowed)

    fieldApp = hasFieldAccess(access)

    ;[forgeAi, unreadMessages] = await Promise.all([getForgeAiHeaderState({ organizationId, access }), messagesHeaderState(organizationId, userId, canMessage)])
  }

  return (
    <SidebarProvider defaultOpen={sidebarCookie ? JSON.parse(sidebarCookie.value) : appConfig.layout === 'vertical'}>
      <CompanyGuard id={tenantContext.activeOrganization?.id || null} name={tenantContext.activeOrganization?.name || null} />
      <Suspense fallback={null}>
        <NavigationProgress />
      </Suspense>
      <VerticalLayout
        navigation={
          <Sidebar
            roles={roles}
            permissions={permissions}
            forgePlatformRole={forgePlatformRole}
            tenantNavigation={tenantNavigation.filter(item => item.routeLive)}
            activeOrganizationName={tenantContext.activeOrganization?.name || null}
            companyLogoSrc={companyLogoSrc}
            companyLogoDarkSrc={companyLogoDarkSrc}
            helpdeskConsole={Boolean(helpdeskStaff?.has('helpdesk.support.view'))}
          />
        }
        header={
          <Header
            organizations={tenantContext.organizations}
            activeOrganizationId={tenantContext.activeOrganization?.id || null}
            forgeAi={forgeAi}
            unreadMessages={unreadMessages}
            fieldApp={fieldApp}
          />
        }
      >
        {tenantContext.supportSession ? (
          <SupportSessionBanner
            organizationName={tenantContext.supportSession.organizationName}
            viewAsName={tenantContext.supportSession.viewAsName}
            expiresAt={tenantContext.supportSession.expiresAt}
          />
        ) : null}
        {children}
      </VerticalLayout>
    </SidebarProvider>
  )
}

export default AdminLayout
