import type { Metadata } from 'next'
import Link from 'next/link'
import { TbFlask } from 'react-icons/tb'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { DueBadge, ExposureBadge } from '@/components/chemicals/ChemicalBadges'
import ChemicalTabs from '@/components/chemicals/ChemicalTabs'
import LegacyRecordsLink from '@/components/legacy/LegacyRecordsLink'
import {
  chemicalRights,
  companyTimeZone,
  currentSdsByChemical,
  eitherGrant,
  listChemicals,
  listContainers,
  listExposures,
  loadChemicalSettings,
  locationNames,
  storageProblemsFromDb,
  viewGrant,
  covers
} from '@/lib/forgeChemicalAccess'
import { addDays, dueStanding, formatDate, todayIn, totalQuantity } from '@/lib/forgeChemicalRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Chemical Safety' }

const Section = ({ title, empty, children, count, name }: { title: string; empty: string; children: React.ReactNode; count: number; name: string }) => (
  <Card data-overview-section={name}>
    <CardHeader>
      <CardTitle className='text-lg'>
        {title} <span className='text-textSecondary text-sm font-normal'>({count})</span>
      </CardTitle>
    </CardHeader>
    <CardContent>{count ? <ul className='flex flex-col gap-2 text-sm'>{children}</ul> : <p className='text-textSecondary text-sm'>{empty}</p>}</CardContent>
  </Card>
)

const MAX = 15

/**
 * Port slice 22: chemical safety at a glance: requests waiting, chemicals without an SDS, SDS reviews due, storage
 * problems, expired and uncounted containers, and exposures over the limit.
 */
const ChemicalOverviewPage = async () => {
  const context = await requireTenantPermission('chemicals.view')
  const organizationId = context.activeOrganization.id
  const rights = await chemicalRights(organizationId, context.user.id, context.access)
  const grant = viewGrant(rights)
  const monitor = eitherGrant(rights.approve, rights.manage)

  const [chemicals, timeZone, settings, locations, containers, storage, exposures] = await Promise.all([
    listChemicals(organizationId),
    companyTimeZone(organizationId),
    loadChemicalSettings(organizationId),
    locationNames(organizationId),
    listContainers({ organizationId, grant }),
    storageProblemsFromDb(organizationId),
    monitor ? listExposures({ organizationId, grant: monitor, overOnly: true }) : Promise.resolve([])
  ])

  const today = todayIn(timeZone)
  const active = chemicals.filter(chemical => chemical.status === 'approved' || chemical.status === 'restricted')
  const sds = await currentSdsByChemical(organizationId, chemicals.map(chemical => chemical.id))
  const byId = new Map(chemicals.map(chemical => [chemical.id, chemical]))
  const requests = chemicals.filter(chemical => chemical.status === 'requested')
  const inUseIds = new Set(containers.map(container => container.chemical_id))
  const noSds = chemicals.filter(chemical => (active.includes(chemical) || inUseIds.has(chemical.id)) && !sds.has(chemical.id))

  const reviews = active
    .filter(chemical => sds.has(chemical.id))
    .map(chemical => ({ chemical, ...dueStanding(chemical.sds_review_due_on, today, settings.expiry_notice_days) }))
    .filter(row => row.standing === 'overdue' || row.standing === 'due_soon')
    .sort((a, b) => String(a.chemical.sds_review_due_on).localeCompare(String(b.chemical.sds_review_due_on)))

  const problems = storage.filter(problem => covers(grant, problem.location_id))
  const expired = containers.filter(container => container.expires_on && container.expires_on < today)
  const uncounted = containers.filter(container => addDays(container.last_counted_on || container.created_at.slice(0, 10), settings.inventory_count_days) < today)

  const name = (chemicalId: string) => {
    const chemical = byId.get(chemicalId)

    return chemical ? (
      <Link href={'/chemicals/' + chemical.id} className='text-primary font-medium hover:underline'>
        {chemical.product_name}
      </Link>
    ) : (
      'Chemical'
    )
  }

  const counts = [
    { key: 'requests', label: 'Requests waiting for approval', value: requests.length, href: '/chemicals/list?status=requested', alert: requests.length > 0 },
    { key: 'no-sds', label: 'No safety data sheet', value: noSds.length, href: '/chemicals/list?problem=no_sds', alert: noSds.length > 0 },
    {
      key: 'sds-review',
      label: 'SDS review overdue',
      value: reviews.filter(row => row.standing === 'overdue').length,
      extra: `${reviews.filter(row => row.standing === 'due_soon').length} due soon`,
      href: '/chemicals/list?problem=sds_review',
      alert: reviews.some(row => row.standing === 'overdue')
    },
    { key: 'storage', label: 'Storage problems', value: problems.length, href: '/chemicals/inventory', alert: problems.length > 0 },
    { key: 'expired', label: 'Expired containers', value: expired.length, href: '/chemicals/inventory?problem=expired', alert: expired.length > 0 },
    { key: 'uncounted', label: 'Containers not counted', value: uncounted.length, extra: `every ${settings.inventory_count_days} days`, href: '/chemicals/inventory?problem=uncounted', alert: uncounted.length > 0 },
    ...(monitor ? [{ key: 'exposures', label: 'Exposures over the limit', value: exposures.length, href: '/chemicals/exposures?result=over_limit', alert: exposures.length > 0 }] : [])
  ]

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary flex items-center gap-3 text-3xl font-bold'>
          <TbFlask />
          Chemical Safety
        </h1>
        <p className='text-textSecondary mt-2'>
          The chemical list, safety data sheets, approvals, containers by location, storage compatibility, GHS labels and exposure monitoring (OSHA 1910.1200, 1910.106,
          1910.1000, 1910.1020).
        </p>
      </div>
      <ChemicalTabs active='overview' canManage={Boolean(rights.manage)} canMonitor={Boolean(monitor)} />
      <LegacyRecordsLink module='chemicals' organizationId={organizationId} grant={grant} />

      <div className='grid gap-4 sm:grid-cols-2 lg:grid-cols-4' data-overview-counts>
        {counts.map(item => (
          <Link key={item.key} href={item.href} className='hover:border-primary rounded-md border p-4' data-overview-count={item.key}>
            <p className='text-sm font-semibold'>{item.label}</p>
            <p className={'text-2xl font-bold' + (item.alert ? ' text-error' : '')} data-count-value>
              {item.value}
            </p>
            {item.extra ? <p className='text-textSecondary text-xs'>{item.extra}</p> : null}
          </Link>
        ))}
      </div>

      <Section title='Requests waiting for approval' empty='No chemical requests are waiting.' count={requests.length} name='requests'>
        {requests.slice(0, MAX).map(chemical => (
          <li key={chemical.id} className='flex flex-wrap items-baseline justify-between gap-2' data-overview-chemical={chemical.product_name}>
            <span>
              {name(chemical.id)} <span className='text-textSecondary'>{chemical.chemical_number}</span>
              {chemical.request_reason ? <span className='text-textSecondary'> · {chemical.request_reason.slice(0, 120)}</span> : null}
            </span>
            <span className='text-textSecondary text-xs'>{sds.has(chemical.id) ? 'SDS on file' : 'No SDS yet'}</span>
          </li>
        ))}
      </Section>

      <Section title='No safety data sheet' empty='Every approved or stocked chemical has an SDS.' count={noSds.length} name='no-sds'>
        {noSds.slice(0, MAX).map(chemical => (
          <li key={chemical.id} data-overview-chemical={chemical.product_name}>
            {name(chemical.id)} <span className='text-textSecondary'>{chemical.chemical_number}</span>
          </li>
        ))}
      </Section>

      <Section title='SDS review overdue or due soon' empty='Every SDS is current.' count={reviews.length} name='sds-review'>
        {reviews.slice(0, MAX).map(row => (
          <li key={row.chemical.id} className='flex flex-wrap items-baseline justify-between gap-2' data-overview-chemical={row.chemical.product_name}>
            <span>{name(row.chemical.id)}</span>
            <DueBadge standing={row.standing} dueOn={row.chemical.sds_review_due_on} />
          </li>
        ))}
      </Section>

      <Section title='Storage problems' empty='No incompatible storage or flammable limit problems.' count={problems.length} name='storage'>
        {problems.slice(0, MAX).map(problem => (
          <li key={problem.location_id + problem.area + problem.message} data-overview-storage={problem.kind}>
            <span className='font-medium'>
              {locations.get(problem.location_id) || 'Location'}, {problem.area}:
            </span>{' '}
            <span className='text-warning'>{problem.message}</span>
          </li>
        ))}
      </Section>

      <Section title='Expired containers' empty='No expired containers in use.' count={expired.length} name='expired'>
        {expired.slice(0, MAX).map(container => (
          <li key={container.id} className='flex flex-wrap items-baseline justify-between gap-2'>
            <span>
              {name(container.chemical_id)} · {locations.get(container.location_id) || ''}, {container.area} · {totalQuantity(container.container_count, container.size, container.unit)}
            </span>
            <Link href={'/chemicals/inventory/' + container.id} className='text-error text-xs hover:underline'>
              Expired {formatDate(container.expires_on)}
            </Link>
          </li>
        ))}
      </Section>

      <Section title='Containers not counted' empty={`Every container was counted in the last ${settings.inventory_count_days} days.`} count={uncounted.length} name='uncounted'>
        {uncounted.slice(0, MAX).map(container => (
          <li key={container.id} className='flex flex-wrap items-baseline justify-between gap-2'>
            <span>
              {name(container.chemical_id)} · {locations.get(container.location_id) || ''}, {container.area}
            </span>
            <Link href={'/chemicals/inventory/' + container.id} className='text-textSecondary text-xs hover:underline'>
              Last counted {formatDate(container.last_counted_on || container.created_at)}
            </Link>
          </li>
        ))}
      </Section>

      {monitor ? (
        <Section title='Exposures over the limit' empty='No exposure samples over the limit.' count={exposures.length} name='exposures'>
          {exposures.slice(0, MAX).map(exposure => (
            <li key={exposure.id} className='flex flex-wrap items-baseline justify-between gap-2'>
              <span>
                {name(exposure.chemical_id)} · {formatDate(exposure.sampled_on)} · {locations.get(exposure.location_id || '') || ''}
              </span>
              <span className='flex items-center gap-2'>
                <ExposureBadge result={exposure.result} limit={exposure.limit_value} />
                {exposure.capa_id ? <span className='text-textSecondary text-xs'>Corrective action open</span> : null}
              </span>
            </li>
          ))}
        </Section>
      ) : null}
    </div>
  )
}

export default ChemicalOverviewPage
