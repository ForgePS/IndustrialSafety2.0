'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import type { IconType } from 'react-icons'
import { TbClipboardCheck, TbHome, TbMessageReport, TbQrcode, TbUser } from 'react-icons/tb'

import { activeFieldTab, FIELD_TABS, type FieldTab } from '@/lib/forgeFieldRules'

const ICONS: Record<FieldTab['key'], IconType> = { home: TbHome, work: TbClipboardCheck, scan: TbQrcode, report: TbMessageReport, me: TbUser }

/** Field slice F1: the tabs. A bar along the bottom on phones, a rail down the side on tablets and up. */
const FieldTabs = ({ workCount }: { workCount: number }) => {
  const active = activeFieldTab(usePathname() || '')

  return (
    <nav
      aria-label='Field app'
      className='bg-backgroundPaper border-divider fixed inset-x-0 bottom-0 z-30 border-t pb-[env(safe-area-inset-bottom)] md:inset-y-0 md:left-0 md:right-auto md:w-24 md:border-r md:border-t-0 md:pb-0 md:pt-20'
    >
      <ul className='mx-auto grid max-w-xl grid-cols-5 md:flex md:max-w-none md:flex-col md:gap-1'>
        {FIELD_TABS.map(tab => {
          const Icon = ICONS[tab.key]
          const current = active === tab.key

          return (
            <li key={tab.key}>
              <Link
                href={tab.href}
                aria-current={current ? 'page' : undefined}
                data-field-tab={tab.key}
                className={
                  'relative flex min-h-16 flex-col items-center justify-center gap-1 px-1 text-xs font-semibold ' +
                  (current ? 'text-primary' : 'text-textSecondary hover:text-textPrimary')
                }
              >
                <Icon className={tab.key === 'scan' ? 'text-3xl' : 'text-2xl'} aria-hidden />
                {tab.label}
                {tab.key === 'work' && workCount ? (
                  <span className='bg-primary absolute right-[22%] top-1.5 min-w-[18px] rounded-full px-1 text-center text-[10px] leading-[18px] text-white' aria-label={`${workCount} open`}>
                    {workCount > 99 ? '99+' : workCount}
                  </span>
                ) : null}
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}

export default FieldTabs
