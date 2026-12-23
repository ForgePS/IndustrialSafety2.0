// Third-party Imports
import Link from 'next/link'
import { clsx } from 'clsx'
import { TbBell, TbLifebuoy, TbMessageCircle } from 'react-icons/tb'
import { Button } from '@repo/ui/components/ui/button'
import LayoutHeader from '@repo/ui/layouts/components/vertical/Header'
import { Separator } from '@repo/ui/components/ui/separator'
import { SidebarTrigger } from '@repo/ui/components/ui/sidebar'
import { verticalLayoutClasses } from '@repo/ui/layouts/utils/layoutClasses'
import type { SearchDataProps } from '@repo/ui/components/search'
import { hasPermission } from '@repo/rbac/utils'
import Search from '@repo/ui/components/search'

// Type Imports
import type { SearchDataItem } from '@/assets/data/searchData'

// Component Imports
import LanguageDropdown from '@components/LanguageDropdown'
import ModeDropdown from '@/components/layout/ModeDropdown'
import UserDropdown from './UserDropdown'
import TenantSwitcher from './TenantSwitcher'
import ForgeAiGlobalAssistant from '@/components/forge-ai/ForgeAiGlobalAssistant'
import { unreadCount } from '@/lib/forgeNotifications'
import { currentUser } from '@/lib/platform/identity'

// Data
import { searchData } from '@/assets/data/searchData'

// Utility function to transform search data
const transformSearchData = (data: SearchDataItem[]): SearchDataProps[] => {
  return data.map(item => {
    let url = item.url

    if (item.dynamicUrl && item.baseUrl !== undefined) {
      url = `/${item.adminRoute ? 'admin' : 'dashboard'}${item.baseUrl}`
    }

    return {
      ...item,
      url: url || '/'
    }
  })
}

const Header = async ({
  organizations = [],
  activeOrganizationId,
  forgeAi = null,
  unreadMessages = null,
  fieldApp = false
}: {
  organizations?: Array<{ id: string; name: string; slug: string; membershipRole: string }>
  activeOrganizationId?: string | null
  forgeAi?: { assistantName: string; commandCenter: boolean } | null

  /** Null for people who don't use conversations. */
  unreadMessages?: number | null

  /** Field slice F1: the person may use the Field app, so the user menu links to it. */
  fieldApp?: boolean
}) => {
  const user = await currentUser()

  const unread = user ? await unreadCount(user.id) : 0
  const userRoles = user?.user_metadata.roles
  const permissions = user?.user_metadata.permissions
  const roles = user?.user_metadata.roles

  const permissionFilteredData = searchData.filter(item => {
    if (!item.permission) return true

    return hasPermission(permissions, item.permission)
  })

  return (
    <LayoutHeader>
      {/* Below lg the header has two lines: the menu and buttons, then the open company and search. From lg it has one, and a
          company name that doesn't fit is shortened before search is. */}
      <div className={clsx(verticalLayoutClasses.headerContent, 'is-full flex items-center justify-between gap-4 max-lg:flex-wrap max-lg:gap-2')}>
        <div className='flex min-w-0 items-center gap-2.5 max-lg:contents'>
          <SidebarTrigger className='-mis-2.5 shrink-0' />
          <Separator orientation='vertical' className='!bs-6 max-lg:hidden' />
          <TenantSwitcher organizations={organizations} activeOrganizationId={activeOrganizationId} />
          <div className='border-input max-lg:is-32 md:max-lg:is-72 shrink-0 max-lg:order-last max-lg:rounded-md max-lg:border'>
            <Search data={transformSearchData(permissionFilteredData)} roles={roles} />
          </div>
        </div>
        {/* Small gaps below lg so these buttons don't cover search. */}
        <div className='flex items-center gap-0.5 sm:gap-2.5 lg:gap-5'>
          {forgeAi ? <ForgeAiGlobalAssistant assistantName={forgeAi.assistantName} commandCenter={forgeAi.commandCenter} /> : null}
          <Button variant='ghost' size='sm' asChild className='hidden sm:inline-flex'>
            <Link href='/help-desk'>
              <TbLifebuoy />
              Need Help?
            </Link>
          </Button>
          {unreadMessages !== null ? (
            <Button variant='ghost' size='icon' asChild className='relative'>
              <Link href='/messaging' aria-label={unreadMessages ? `Messages, ${unreadMessages > 99 ? 'more than 99' : unreadMessages} unread` : 'Messages'} data-messages-icon={unreadMessages}>
                <TbMessageCircle className='text-xl' />
                {unreadMessages ? (
                  <span className='bg-destructive absolute -right-0.5 -top-0.5 min-w-[18px] rounded-full px-1 text-center text-[10px] font-semibold leading-[18px] text-white'>
                    {unreadMessages > 99 ? '99+' : unreadMessages}
                  </span>
                ) : null}
              </Link>
            </Button>
          ) : null}
          <Button variant='ghost' size='icon' asChild className='relative'>
            <Link href='/notifications' aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}>
              <TbBell className='text-xl' />
              {unread ? (
                <span className='bg-destructive absolute -right-0.5 -top-0.5 min-w-[18px] rounded-full px-1 text-center text-[10px] font-semibold leading-[18px] text-white'>
                  {unread > 99 ? '99+' : unread}
                </span>
              ) : null}
            </Link>
          </Button>
          <ModeDropdown />
          <LanguageDropdown />
          <UserDropdown user={user} roles={userRoles} fieldApp={fieldApp} />
        </div>
      </div>
    </LayoutHeader>
  )
}

export default Header
