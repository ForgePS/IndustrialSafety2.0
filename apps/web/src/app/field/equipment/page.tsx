import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { TbChevronRight } from 'react-icons/tb'

import { appPath } from '@/lib/appPath'
import { fieldPage } from '@/lib/forgeField'
import { listFieldEquipment } from '@/lib/forgeFieldPlaces'
import { EQUIPMENT_STATUS_LABELS, fieldEquipmentPath, matchesEquipmentSearch } from '@/lib/forgeFieldRules'

export const metadata: Metadata = { title: 'Equipment' }

const LIMIT = 200

/**
 * Field slice F2: equipment the person can see, at the chosen location, out of service first. Search by number, name,
 * serial or type; "Out of service only" narrows it further.
 */
const FieldEquipmentList = async ({ searchParams }: { searchParams: Promise<{ q?: string; status?: string; all?: string }> }) => {
  const session = await fieldPage()
  const { q, status, all } = await searchParams
  const assets = await listFieldEquipment(session)

  if (!assets) redirect('/field')

  const everywhere = all === '1' || !session.locationId
  const atLocation = everywhere ? assets : assets.filter(asset => asset.location_id === session.locationId)
  const outOnly = status === 'out_of_service'
  const shown = atLocation.filter(asset => (!outOnly || asset.status === 'out_of_service') && matchesEquipmentSearch(asset, q))
  const outCount = atLocation.filter(asset => asset.status === 'out_of_service').length

  const query = (next: Record<string, string | null>) => {
    const params = new URLSearchParams()
    const merged = { q: q || null, status: status || null, all: all || null, ...next }

    for (const [key, value] of Object.entries(merged)) if (value) params.set(key, value)

    return params.size ? `/field/equipment?${params}` : '/field/equipment'
  }

  return (
    <div className='flex flex-col gap-4'>
      <div>
        <h1 className='text-textPrimary text-2xl font-extrabold'>Equipment</h1>
        <p className='text-textSecondary text-sm'>
          {atLocation.length} {everywhere ? 'you can see' : 'at this location'}
          {outCount ? ` · ${outCount} out of service` : ''}
        </p>
      </div>

      <form action={appPath('/field/equipment')} className='flex gap-2' role='search'>
        <label className='sr-only' htmlFor='equipment-search'>
          Search equipment
        </label>
        <input
          id='equipment-search'
          name='q'
          defaultValue={q || ''}
          placeholder='Number, name, serial or type'
          className='border-divider bg-backgroundPaper min-h-12 min-w-0 flex-1 rounded-lg border px-3 text-base'
          autoComplete='off'
        />
        {status ? <input type='hidden' name='status' value={status} /> : null}
        {all ? <input type='hidden' name='all' value={all} /> : null}
        <button type='submit' className='bg-primary min-h-12 rounded-lg px-4 font-semibold text-white'>
          Search
        </button>
      </form>

      <div className='flex flex-wrap gap-2'>
        <Link
          href={query({ status: outOnly ? null : 'out_of_service' })}
          aria-pressed={outOnly}
          className={'inline-flex min-h-10 items-center rounded-full border px-3 text-sm font-semibold ' + (outOnly ? 'border-red-600 bg-red-600 text-white' : 'bg-backgroundPaper border-divider')}
          data-testid='equipment-out-filter'
        >
          Out of service only
        </Link>
        {session.locationId ? (
          <Link href={query({ all: everywhere ? null : '1' })} className='bg-backgroundPaper border-divider inline-flex min-h-10 items-center rounded-full border px-3 text-sm font-semibold'>
            {everywhere ? 'Only this location' : 'All my locations'}
          </Link>
        ) : null}
      </div>

      {shown.length ? (
        <ul className='bg-backgroundPaper divide-divider border-divider divide-y overflow-hidden rounded-lg border'>
          {shown.slice(0, LIMIT).map(asset => (
            <li key={asset.id} data-equipment={asset.asset_number}>
              <Link href={fieldEquipmentPath(asset.id)} className='hover:bg-actionHover flex min-h-16 items-center gap-3 px-4 py-3'>
                <div className='min-w-0 flex-1'>
                  <p className='text-textPrimary truncate font-semibold'>{asset.name}</p>
                  <p className='text-textSecondary truncate text-sm'>{[asset.asset_number, asset.asset_type, everywhere ? asset.locations?.name : null].filter(Boolean).join(' · ')}</p>
                </div>
                {asset.status !== 'active' ? (
                  <span className={'shrink-0 rounded px-2 py-0.5 text-xs font-bold ' + (asset.status === 'out_of_service' ? 'bg-red-600 text-white' : 'bg-slate-200 text-slate-800')}>
                    {EQUIPMENT_STATUS_LABELS[asset.status] || asset.status}
                  </span>
                ) : null}
                <TbChevronRight className='text-textSecondary shrink-0 text-xl' aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className='bg-backgroundPaper border-divider text-textSecondary rounded-lg border p-6 text-center'>No equipment matches.</p>
      )}
      {shown.length > LIMIT ? <p className='text-textSecondary text-sm'>Showing the first {LIMIT}. Search to narrow the list.</p> : null}
    </div>
  )
}

export default FieldEquipmentList
