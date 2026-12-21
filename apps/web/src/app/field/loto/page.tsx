import type { Metadata } from 'next'
import Link from 'next/link'
import { TbChevronRight, TbLock, TbSearch } from 'react-icons/tb'

import { fieldPage } from '@/lib/forgeField'
import { loadFieldLoto, requireFieldModule } from '@/lib/forgeFieldSafety'
import { fieldLotoProcedures } from '@/lib/forgeFieldSafetyRules'
import { LOCKOUT_STATUS_LABELS, type LockoutStatus } from '@/lib/forgeLotoRules'

export const metadata: Metadata = { title: 'LOTO' }

/**
 * Field slice F4: LOTO. Lockouts open now at the chosen location, then the approved procedures to find a machine by
 * name or number (a machine's QR code opens its procedure through Scan).
 */
const FieldLoto = async ({ searchParams }: { searchParams: Promise<{ q?: string }> }) => {
  const session = await fieldPage()
  const grant = requireFieldModule(session, '/loto', ['loto.view'])
  const { q = '' } = await searchParams
  const data = await loadFieldLoto(session, grant)
  const procedures = fieldLotoProcedures(data.procedures, q, session.locationId)
  const lockouts = data.lockouts.filter(row => !session.locationId || !row.locationId || row.locationId === session.locationId)

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary text-2xl font-extrabold'>Lockout / Tagout</h1>
        <p className='text-textSecondary text-sm'>Find the machine, follow its procedure step by step.</p>
      </div>

      {lockouts.length ? (
        <section aria-labelledby='field-loto-open'>
          <h2 id='field-loto-open' className='text-textPrimary mb-2 text-lg font-bold'>
            Locked out now
          </h2>
          <ul className='flex flex-col gap-2'>
            {lockouts.map(lockout => (
              <li key={lockout.id}>
                <Link
                  href={`/field/loto/lockouts/${lockout.id}`}
                  className='flex min-h-16 items-center gap-3 rounded-lg border border-red-600/40 bg-red-50 p-3 text-red-950'
                  data-field-lockout={lockout.number}
                >
                  <TbLock className='shrink-0 text-2xl' aria-hidden />
                  <div className='min-w-0 flex-1'>
                    <p className='font-bold'>{lockout.equipment}</p>
                    <p className='text-xs'>
                      {lockout.number} · {LOCKOUT_STATUS_LABELS[lockout.status as LockoutStatus] || lockout.status} · {lockout.locksOn} {lockout.locksOn === 1 ? 'lock' : 'locks'} on
                    </p>
                    {lockout.work ? <p className='truncate text-xs'>{lockout.work}</p> : null}
                  </div>
                  <TbChevronRight className='shrink-0 text-xl' aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby='field-loto-procedures' className='flex flex-col gap-3'>
        <h2 id='field-loto-procedures' className='text-textPrimary text-lg font-bold'>
          Procedures
        </h2>
        <form role='search' className='flex gap-2'>
          <label htmlFor='field-loto-q' className='sr-only'>
            Search machines and procedures
          </label>
          <input
            id='field-loto-q'
            name='q'
            defaultValue={q}
            placeholder='Machine, number or procedure'
            className='border-input bg-backgroundPaper text-textPrimary h-12 min-w-0 flex-1 rounded-lg border px-3 text-base'
          />
          <button type='submit' className='bg-primary flex h-12 w-12 items-center justify-center rounded-lg text-white' aria-label='Search'>
            <TbSearch className='text-xl' aria-hidden />
          </button>
        </form>
        {procedures.length ? (
          <ul className='flex flex-col gap-2'>
            {procedures.map(row => (
              <li key={row.id}>
                <Link
                  href={`/field/loto/${row.id}`}
                  className='bg-backgroundPaper border-divider hover:border-primary flex min-h-16 items-center gap-3 rounded-lg border p-3'
                  data-field-procedure={row.procedureNumber || row.id}
                >
                  <div className='min-w-0 flex-1'>
                    <p className='text-textPrimary font-bold'>{row.assetName || row.title}</p>
                    <p className='text-textSecondary text-xs'>
                      {[row.assetNumber, row.procedureNumber, row.revision ? `Rev ${row.revision}` : null, row.locationName].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                  {row.lockedOut ? <span className='rounded bg-red-600 px-2 py-0.5 text-xs font-bold text-white'>Locked out</span> : null}
                  <TbChevronRight className='text-textSecondary shrink-0 text-xl' aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className='bg-backgroundPaper border-divider text-textSecondary rounded-lg border p-4 text-sm'>
            {q ? 'No approved procedure matches that search.' : 'No approved procedures here yet.'}
          </p>
        )}
      </section>
    </div>
  )
}

export default FieldLoto
