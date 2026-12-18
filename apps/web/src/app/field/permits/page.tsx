import type { Metadata } from 'next'
import Link from 'next/link'
import { TbChevronRight } from 'react-icons/tb'

import { formatWhen, timeLeftLabel } from '@/components/permits/format'
import { fieldPage } from '@/lib/forgeField'
import { loadFieldPermits, requireFieldModule } from '@/lib/forgeFieldSafety'
import { companyTimeZone } from '@/lib/forgePermitAccess'
import { minutesLeft, PERMIT_ROLE_LABELS, PERMIT_STATUS_LABELS, PERMIT_TYPE_INFO, PERMIT_TYPES, type PermitStatus, type PermitType } from '@/lib/forgePermitRules'

export const metadata: Metadata = { title: 'Permits' }

const TONE: Record<string, string> = {
  active: 'bg-green-600 text-white',
  suspended: 'bg-red-600 text-white',
  approved: 'bg-sky-600 text-white',
  requested: 'bg-slate-200 text-slate-900'
}

/**
 * Field slice F4: today's work permits at the chosen location: waiting for approval, approved, active or suspended,
 * starting within 24 hours. Permits the person is named on come first. Raising a permit stays on the full site.
 */
const FieldPermits = async () => {
  const session = await fieldPage()

  requireFieldModule(session, '/permits', ['permits.view', 'permits.request', 'permits.approve', 'permits.manage'])

  const [rows, timeZone] = await Promise.all([loadFieldPermits(session), companyTimeZone(session.organizationId)])
  const now = new Date()

  const permits = rows
    .filter(row => !session.locationId || row.location_id === session.locationId)
    .sort((a, b) => Number(b.myRoles.length > 0) - Number(a.myRoles.length > 0) || String(a.valid_from).localeCompare(String(b.valid_from)))

  const byType = PERMIT_TYPES.map(type => ({ type, rows: permits.filter(row => row.permit_type === type) })).filter(group => group.rows.length)

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary text-2xl font-extrabold'>Work permits</h1>
        <p className='text-textSecondary text-sm'>Today&apos;s permits. Scan the QR code on a posted permit to open it.</p>
      </div>
      {byType.length ? (
        byType.map(group => (
          <section key={group.type} aria-labelledby={`field-permits-${group.type}`}>
            <h2 id={`field-permits-${group.type}`} className='text-textPrimary mb-2 text-lg font-bold'>
              {PERMIT_TYPE_INFO[group.type as PermitType].label}
            </h2>
            <ul className='flex flex-col gap-2'>
              {group.rows.map(row => {
                const left = minutesLeft(row, now)

                return (
                  <li key={row.id}>
                    <Link href={`/field/permits/${row.id}`} className='bg-backgroundPaper border-divider hover:border-primary flex min-h-16 items-center gap-3 rounded-lg border p-3' data-field-permit={row.permit_number}>
                      <div className='min-w-0 flex-1'>
                        <p className='text-textPrimary font-bold'>
                          {row.permit_number}: {row.title}
                        </p>
                        <p className='text-textSecondary text-xs'>
                          {[row.work_area, row.locationName, `${formatWhen(row.valid_from, timeZone)} – ${formatWhen(row.valid_until, timeZone)}`].filter(Boolean).join(' · ')}
                        </p>
                        {row.myRoles.length ? <p className='text-primary text-xs font-semibold'>You: {row.myRoles.map((role: string) => PERMIT_ROLE_LABELS[role] || role).join(', ')}</p> : null}
                        {left !== null && left < 60 ? <p className='text-xs font-semibold text-red-700'>{timeLeftLabel(left)}</p> : null}
                      </div>
                      <span className={'shrink-0 rounded px-2 py-0.5 text-xs font-bold ' + (TONE[row.status] || 'bg-slate-200')}>{PERMIT_STATUS_LABELS[row.status as PermitStatus] || row.status}</span>
                      <TbChevronRight className='text-textSecondary shrink-0 text-xl' aria-hidden />
                    </Link>
                  </li>
                )
              })}
            </ul>
          </section>
        ))
      ) : (
        <p className='bg-backgroundPaper border-divider text-textSecondary rounded-lg border p-4 text-sm'>No permits today{session.locationId ? ' at this location' : ''}.</p>
      )}
    </div>
  )
}

export default FieldPermits
