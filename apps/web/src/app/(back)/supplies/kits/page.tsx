import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import { DueBadge, FilterLinks, KitStatusBadge, SupplyHeader, SupplyTabs } from '@/components/supplies/SupplyBadges'
import { companyTimeZone, loadSupplySettings, nameMaps } from '@/lib/forgeSupplyAccess'
import { kitContents, listKits } from '@/lib/forgeSupplyPurchasing'
import type { KitType } from '@/lib/forgeSupplyRules'
import { dueState, formatDate, KIT_TYPE_LABELS, kitStatusFor, todayIn } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'Kits' }

/** Port slice 28c: first aid, spill, eyewash and other kits: their state today and when each is next due a check. */
const KitsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const params = await searchParams
  const page = await supplyPage()
  const archived = params.show === 'archived'

  const [kits, names, settings, timeZone] = await Promise.all([
    listKits(page.organizationId, page.grant, { archived }),
    nameMaps(page.organizationId),
    loadSupplySettings(page.organizationId),
    companyTimeZone(page.organizationId)
  ])

  const contents = await kitContents(kits.map(kit => kit.id))
  const today = todayIn(timeZone)

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title='Kits'
        description='What should be in each kit, what is in it now, and when it is next checked.'
      >
        {page.rights.manage ? (
          <Button asChild>
            <Link href='/supplies/kits/new'>New kit</Link>
          </Button>
        ) : null}
      </SupplyHeader>
      <SupplyTabs active='kits' canManage={page.canCatalog} />
      <FilterLinks
        name='kits'
        active={archived ? 'archived' : 'active'}
        links={[
          { key: 'active', label: 'In use', href: '/supplies/kits' },
          { key: 'archived', label: 'Archived', href: '/supplies/kits?show=archived' }
        ]}
      />
      <Card>
        <CardContent className='overflow-x-auto p-0'>
          {kits.length ? (
            <table className='w-full text-sm'>
              <thead className='text-textSecondary border-b text-left text-xs uppercase'>
                <tr>
                  <th className='px-3 py-2'>Kit</th>
                  <th className='px-3 py-2'>Kind</th>
                  <th className='px-3 py-2'>Where</th>
                  <th className='px-3 py-2'>Last checked</th>
                  <th className='px-3 py-2'>Next check</th>
                  <th className='px-3 py-2'>State</th>
                </tr>
              </thead>
              <tbody>
                {kits.map(kit => {
                  const state = kitStatusFor(kit.status, contents.get(kit.id) || [], today)

                  return (
                    <tr key={kit.id} className='border-b last:border-0' data-kit-row={kit.name}>
                      <td className='px-3 py-2'>
                        <Link href={'/supplies/kits/' + kit.id} className='font-medium hover:underline'>
                          {kit.name}
                        </Link>
                        <span className='text-textSecondary block text-xs'>{kit.kit_number}</span>
                      </td>
                      <td className='px-3 py-2'>{KIT_TYPE_LABELS[kit.kit_type as KitType] || kit.kit_type}</td>
                      <td className='px-3 py-2'>
                        {kit.placement || names.rooms.get(kit.supply_location_id)}
                        {kit.placement ? (
                          <span className='text-textSecondary block text-xs'>
                            {names.rooms.get(kit.supply_location_id)}
                          </span>
                        ) : null}
                      </td>
                      <td className='px-3 py-2'>{formatDate(kit.last_checked_on)}</td>
                      <td className='px-3 py-2'>
                        {kit.next_check_on && !archived ? (
                          <DueBadge
                            state={dueState(kit.next_check_on, today, settings.inspection_warning_days)}
                            label={formatDate(kit.next_check_on)}
                          />
                        ) : (
                          formatDate(kit.next_check_on)
                        )}
                      </td>
                      <td className='px-3 py-2'>
                        <KitStatusBadge status={state} />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          ) : (
            <p className='text-textSecondary p-4 text-sm'>{archived ? 'No archived kits.' : 'No kits set up yet.'}</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default KitsPage
