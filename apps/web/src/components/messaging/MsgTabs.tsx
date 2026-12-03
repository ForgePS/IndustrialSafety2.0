import Link from 'next/link'

import type { MsgRights } from '@/lib/forgeMessagingAccess'

/** Port slice 26: tabs for the Messaging section. Everyone has announcements and their own preferences. */
const TABS = [
  { key: 'conversations', label: 'Conversations', href: '/messaging', right: 'use' },
  { key: 'announcements', label: 'Announcements', href: '/messaging/announcements' },
  { key: 'preferences', label: 'My preferences', href: '/messaging/preferences' },
  { key: 'groups', label: 'Groups', href: '/messaging/groups', right: 'manage' },
  { key: 'templates', label: 'Templates', href: '/messaging/templates', right: 'manage' },
  { key: 'consents', label: 'Text consents', href: '/messaging/consents', right: 'manage' },
  { key: 'settings', label: 'Settings', href: '/messaging/settings', right: 'manage' }
] as const

const MsgTabs = ({ active, rights }: { active: (typeof TABS)[number]['key']; rights: MsgRights }) => (
  <nav aria-label='Messaging' className='flex flex-wrap gap-1 border-b'>
    {TABS.filter(tab => !('right' in tab) || rights[tab.right]).map(tab => (
      <Link
        key={tab.key}
        href={tab.href}
        aria-current={active === tab.key ? 'page' : undefined}
        className={
          '-mb-px border-b-2 px-3 py-2 text-sm font-medium ' +
          (active === tab.key ? 'border-primary text-primary' : 'text-textSecondary hover:text-textPrimary border-transparent')
        }
      >
        {tab.label}
      </Link>
    ))}
  </nav>
)

export default MsgTabs
