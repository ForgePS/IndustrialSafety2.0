import type { ReactNode } from 'react'

import Link from 'next/link'
import { TbBell } from 'react-icons/tb'

import FieldLocationPicker from '@/components/field/FieldLocationPicker'
import FieldTabs from '@/components/field/FieldTabs'
import CompanyGuard from '@/components/layout/CompanyGuard'
import FieldOfflineAgent from '@/components/field/offline/FieldOfflineAgent'
import { loadFieldAlerts, loadMyWork, type FieldSession } from '@/lib/forgeField'
import { matchesFieldLocation } from '@/lib/forgeFieldRules'

/**
 * Field slices F1 and F2: the Field app's frame. A top bar (company, location, alerts), the page, and the tabs. Used
 * by the /field layout and, for signed-in members with field.access, by the scan pages (/scan/<token>/...), so a
 * code scanned from the Field app stays in it.
 */
const FieldFrame = async ({ session, children }: { session: FieldSession; children: ReactNode }) => {
  const [work, alerts] = await Promise.all([loadMyWork(session), loadFieldAlerts(session)])
  const workCount = work.items.filter(item => matchesFieldLocation(item, session.locationId)).length
  const user = session.user as any

  return (
    <div className='bg-background min-h-dvh pb-[calc(4.5rem+env(safe-area-inset-bottom))] md:pb-0 md:pl-24' data-field-app>
      <CompanyGuard id={session.organizationId} name={session.organizationName} />
      <a href='#field-main' className='sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-white focus:p-2 focus:text-black'>
        Skip to content
      </a>
      <header className='sticky top-0 z-40 bg-slate-800 pt-[env(safe-area-inset-top)] text-white'>
        <div className='mx-auto flex max-w-3xl items-center gap-3 px-4 py-2.5'>
          <div className='min-w-0 flex-1'>
            <p className='truncate text-[11px] font-semibold uppercase tracking-wide opacity-80' data-testid='field-company'>
              {session.organizationName}
            </p>
            <FieldLocationPicker locations={session.locations} value={session.locationId} />
          </div>
          <Link
            href='/field/alerts'
            className='relative flex size-11 shrink-0 items-center justify-center rounded-full hover:bg-white/10'
            aria-label={alerts.unread ? `Alerts, ${alerts.unread} unread` : 'Alerts'}
            data-testid='field-bell'
          >
            <TbBell className='text-2xl' aria-hidden />
            {alerts.unread || alerts.emergencies.length ? (
              <span className='absolute right-0.5 top-0.5 min-w-[18px] rounded-full bg-red-600 px-1 text-center text-[10px] font-semibold leading-[18px]'>
                {alerts.unread + alerts.emergencies.length > 99 ? '99+' : alerts.unread + alerts.emergencies.length}
              </span>
            ) : null}
          </Link>
        </div>
      </header>
      <FieldOfflineAgent
        organizationId={session.organizationId}
        userId={session.userId}
        organizationName={session.organizationName}
        personName={user.user_metadata?.full_name || user.user_metadata?.name || user.email || ''}
        locationId={session.locationId}
      />
      <main id='field-main' className='mx-auto w-full max-w-3xl px-4 py-5'>
        {children}
      </main>
      <FieldTabs workCount={workCount} />
    </div>
  )
}

export default FieldFrame
