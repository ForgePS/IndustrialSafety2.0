import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import { ChemicalStatusBadge, DueBadge, Pictograms, SignalWordBadge } from '@/components/chemicals/ChemicalBadges'
import ChemicalTabs from '@/components/chemicals/ChemicalTabs'
import { appPath } from '@/lib/appPath'
import { chemicalRights, companyTimeZone, currentSdsByChemical, eitherGrant, listChemicals, listContainers, loadChemicalSettings, viewGrant } from '@/lib/forgeChemicalAccess'
import { CHEMICAL_STATUS_LABELS, dueStanding, todayIn } from '@/lib/forgeChemicalRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Chemicals' }

const PROBLEMS: Record<string, string> = { no_sds: 'No safety data sheet', sds_review: 'SDS review due or overdue' }

/** Port slice 22: the chemical catalog, with search and status / SDS filters. */
const ChemicalListPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('chemicals.view')
  const organizationId = context.activeOrganization.id
  const rights = await chemicalRights(organizationId, context.user.id, context.access)
  const query = await searchParams
  const one = (key: string) => (typeof query[key] === 'string' ? (query[key] as string) : '')
  const status = one('status') in CHEMICAL_STATUS_LABELS || one('status') === 'all' ? one('status') : ''
  const problem = one('problem') in PROBLEMS ? one('problem') : ''
  const search = one('q').trim().toLowerCase()

  const [all, timeZone, settings, containers] = await Promise.all([listChemicals(organizationId), companyTimeZone(organizationId), loadChemicalSettings(organizationId), listContainers({ organizationId, grant: viewGrant(rights) })])
  const today = todayIn(timeZone)
  const sds = await currentSdsByChemical(organizationId, all.map(chemical => chemical.id))
  const inUse = new Map<string, number>()

  for (const container of containers) inUse.set(container.chemical_id, (inUse.get(container.chemical_id) || 0) + 1)

  const rows = all
    .map(chemical => ({ chemical, sds: sds.get(chemical.id) || null, review: dueStanding(chemical.sds_review_due_on, today, settings.expiry_notice_days) }))
    .filter(
      ({ chemical, sds: current, review }) =>
        (status === 'all' || (status ? chemical.status === status : !['rejected', 'discontinued'].includes(chemical.status))) &&
        (!problem ||
          (problem === 'no_sds' && !current && (['approved', 'restricted'].includes(chemical.status) || inUse.has(chemical.id))) ||
          (problem === 'sds_review' && current && ['approved', 'restricted'].includes(chemical.status) && (review.standing === 'overdue' || review.standing === 'due_soon'))) &&
        (!search ||
          [chemical.chemical_number, chemical.product_name, chemical.manufacturer, chemical.product_code, chemical.synonyms].filter(Boolean).join(' ').toLowerCase().includes(search))
    )

  const field = 'bg-background rounded-md border px-3 py-2 text-sm'

  return (
    <div className='flex flex-col gap-6'>
      <div className='flex flex-wrap items-start justify-between gap-4'>
        <div>
          <h1 className='text-textPrimary text-3xl font-bold'>Chemicals</h1>
          <p className='text-textSecondary mt-2'>The company&apos;s chemical list: approval, signal word, pictograms and safety data sheets.</p>
        </div>
        {rights.request || rights.manage ? (
          <Button asChild>
            <Link href='/chemicals/new' data-new-chemical>
              {rights.manage ? 'Add chemical' : 'Request a chemical'}
            </Link>
          </Button>
        ) : null}
      </div>
      <ChemicalTabs active='catalog' canManage={Boolean(rights.manage)} canMonitor={Boolean(eitherGrant(rights.approve, rights.manage))} />
      <form method='get' className='flex flex-wrap items-end gap-2' data-chemical-filters>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Search
          <input name='q' defaultValue={one('q')} placeholder='Name, number, manufacturer' className={field} />
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Status
          <select name='status' defaultValue={status} className={field}>
            <option value=''>Requested and approved</option>
            {Object.entries(CHEMICAL_STATUS_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
            <option value='all'>Every status</option>
          </select>
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Needs attention
          <select name='problem' defaultValue={problem} className={field}>
            <option value=''>Any</option>
            {Object.entries(PROBLEMS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <Button type='submit' variant='outline' size='sm'>
          Filter
        </Button>
      </form>
      {rows.length ? (
        <Card>
          <CardContent className='overflow-x-auto p-0'>
            <table className='w-full border-collapse text-sm' data-chemical-list>
              <thead>
                <tr className='border-b text-left'>
                  <th className='px-4 py-2 font-semibold'>Chemical</th>
                  <th className='px-4 py-2 font-semibold'>Hazards</th>
                  <th className='px-4 py-2 font-semibold'>SDS</th>
                  <th className='px-4 py-2 font-semibold'>In use</th>
                  <th className='px-4 py-2 font-semibold'>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ chemical, sds: current, review }) => (
                  <tr key={chemical.id} className='border-b align-top last:border-0' data-chemical-row={chemical.product_name}>
                    <td className='px-4 py-2'>
                      <Link href={'/chemicals/' + chemical.id} className='text-primary font-medium hover:underline'>
                        {chemical.product_name}
                      </Link>
                      <span className='text-textSecondary text-xs'> {chemical.chemical_number}</span>
                      {chemical.manufacturer ? <p className='text-textSecondary text-xs'>{chemical.manufacturer}</p> : null}
                    </td>
                    <td className='px-4 py-2'>
                      <div className='flex flex-col gap-1'>
                        <SignalWordBadge word={chemical.signal_word} />
                        <Pictograms pictograms={chemical.pictograms} size={28} showLabel={false} />
                      </div>
                    </td>
                    <td className='px-4 py-2 text-xs'>
                      {current ? (
                        <div className='flex flex-col gap-1'>
                          <a href={appPath('/chemicals/sds/' + current.id)} target='_blank' rel='noreferrer' className='text-primary hover:underline'>
                            Revised {current.revision_date}
                          </a>
                          {['approved', 'restricted'].includes(chemical.status) && review.standing !== 'current' ? <DueBadge standing={review.standing} dueOn={chemical.sds_review_due_on} label='Review' /> : null}
                        </div>
                      ) : (
                        <span className='text-error' data-no-sds>
                          None on file
                        </span>
                      )}
                    </td>
                    <td className='px-4 py-2'>{inUse.get(chemical.id) || 0}</td>
                    <td className='px-4 py-2'>
                      <ChemicalStatusBadge status={chemical.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className='text-textSecondary p-6 text-center text-sm'>No chemicals match.</CardContent>
        </Card>
      )}
    </div>
  )
}

export default ChemicalListPage
