import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { CountContainerButton, DisposeContainerButton } from '@/components/chemicals/ChemicalActionButtons'
import { ContainerStatusBadge } from '@/components/chemicals/ChemicalBadges'
import ChemicalTabs from '@/components/chemicals/ChemicalTabs'
import ContainerForm from '@/components/chemicals/ContainerForm'
import { Detail } from '@/components/permits/PermitDetails'
import { formatWhen } from '@/components/permits/format'
import { chemicalRights, companyTimeZone, covers, eitherGrant, loadChemical, loadContainer, loadContainerLog, locationNames, rightsAt, userNameMap } from '@/lib/forgeChemicalAccess'
import { CONTAINER_TYPES, formatDate, INVENTORY_ACTION_LABELS, STORAGE_TYPES, totalQuantity } from '@/lib/forgeChemicalRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

import { containerFormData } from '../containerFormData'
import { containerFormValues } from '../../formValues'

export const metadata: Metadata = { title: 'Container' }

/** Port slice 22: one container: details, its history (append-only), and edit / count / dispose for inventory keepers at its location. */
const ContainerPage = async ({ params }: { params: Promise<{ containerId: string }> }) => {
  const { containerId } = await params
  const context = await requireTenantPermission('chemicals.view')
  const organizationId = context.activeOrganization.id
  const rights = await chemicalRights(organizationId, context.user.id, context.access)
  const container = await loadContainer(organizationId, containerId)

  if (!container || !rightsAt(rights, container.location_id).view) notFound()

  const keeper = eitherGrant(rights.inventory, rights.manage)
  const mayKeep = covers(keeper, container.location_id) && container.status === 'in_use'

  const [chemical, log, locations, timeZone, formData] = await Promise.all([
    loadChemical(organizationId, container.chemical_id),
    loadContainerLog(organizationId, container.id),
    locationNames(organizationId),
    companyTimeZone(organizationId),
    mayKeep ? containerFormData(organizationId, rights) : Promise.resolve(null)
  ])

  const users = await userNameMap(log.map(row => row.actor_user_id))

  // The container's own chemical stays choosable while editing even if it is no longer stockable.
  const chemicals = formData
    ? formData.chemicals.some(item => item.id === container.chemical_id) || !chemical
      ? formData.chemicals
      : [
          ...formData.chemicals,
          {
            id: chemical.id,
            chemical_number: chemical.chemical_number,
            product_name: chemical.product_name,
            status: chemical.status,
            allowed_location_ids: chemical.allowed_location_ids,
            hazard_classes: chemical.hazard_classes,
            corrosive_kind: chemical.corrosive_kind,
            flammable_category: chemical.flammable_category
          }
        ]
    : []

  return (
    <div className='flex flex-col gap-6' data-container-page={container.id}>
      <div className='flex flex-wrap items-start justify-between gap-4'>
        <div>
          <Link href='/chemicals/inventory' className='text-primary text-sm hover:underline'>
            ← Inventory
          </Link>
          <div className='mt-1 flex flex-wrap items-center gap-3'>
            <h1 className='text-textPrimary text-3xl font-bold'>{chemical?.product_name || 'Container'}</h1>
            <ContainerStatusBadge status={container.status} />
          </div>
          <p className='text-textSecondary mt-2'>
            {locations.get(container.location_id) || 'Location'} · {container.area}
          </p>
        </div>
        <div className='flex flex-wrap gap-2'>
          {mayKeep ? <CountContainerButton containerId={container.id} current={container.container_count} /> : null}
          {covers(keeper, container.location_id) && container.status !== 'disposed' ? <DisposeContainerButton containerId={container.id} /> : null}
          {chemical ? (
            <Link href={'/chemicals/' + chemical.id} className='text-primary self-center text-sm hover:underline'>
              Chemical record
            </Link>
          ) : null}
        </div>
      </div>
      <ChemicalTabs active='inventory' canManage={Boolean(rights.manage)} canMonitor={Boolean(eitherGrant(rights.approve, rights.manage))} />

      <Card>
        <CardContent className='pt-6'>
          <dl className='grid gap-3 text-sm md:grid-cols-4'>
            <Detail label='Quantity'>
              <span data-container-quantity>
                {container.container_count} × {totalQuantity(1, container.size, container.unit)} ({totalQuantity(container.container_count, container.size, container.unit)})
              </span>
            </Detail>
            <Detail label='Stored in'>{STORAGE_TYPES[container.storage_type] || container.storage_type}</Detail>
            <Detail label='Container'>{CONTAINER_TYPES[container.container_type] || container.container_type}</Detail>
            <Detail label='Lot'>{container.lot_number}</Detail>
            <Detail label='Received'>{container.received_on ? formatDate(container.received_on) : ''}</Detail>
            <Detail label='Expires'>{container.expires_on ? formatDate(container.expires_on) : ''}</Detail>
            <Detail label='Last counted'>{formatDate(container.last_counted_on || container.created_at)}</Detail>
            <Detail label='Secondary container'>{container.secondary_container ? (container.labeled ? 'Yes, labeled' : 'Yes, NOT labeled') : 'No'}</Detail>
            {container.disposed_on ? <Detail label='Disposed of'>{formatDate(container.disposed_on)}</Detail> : null}
            {container.notes ? <Detail label='Notes'>{container.notes}</Detail> : null}
          </dl>
        </CardContent>
      </Card>

      {mayKeep && formData ? (
        <Card>
          <CardHeader className='pb-2'>
            <CardTitle className='text-base'>Edit or move</CardTitle>
          </CardHeader>
          <CardContent>
            <ContainerForm
              containerId={container.id}
              initial={containerFormValues(container, { today: formData.today })}
              chemicals={chemicals}
              locations={formData.locations}
              existing={formData.existing}
              requireApproval={formData.settings.require_approval}
              blockStorageProblems={formData.settings.block_storage_problems}
              today={formData.today}
            />
          </CardContent>
        </Card>
      ) : null}

      <Card data-container-history>
        <CardHeader className='pb-2'>
          <CardTitle className='text-base'>History</CardTitle>
        </CardHeader>
        <CardContent className='text-sm'>
          {log.length ? (
            <ul className='flex flex-col gap-1'>
              {log.map(row => (
                <li key={row.id} className='flex flex-wrap justify-between gap-2' data-container-log={row.action}>
                  <span>
                    <span className='font-medium'>{INVENTORY_ACTION_LABELS[row.action] || row.action}</span>
                    {row.count_before !== null && row.count_after !== null && row.count_before !== row.count_after ? ` · ${row.count_before} → ${row.count_after}` : row.count_after !== null ? ` · ${row.count_after}` : ''}
                    {row.action === 'moved' ? ` · from ${locations.get(row.location_before) || ''}, ${row.area_before} to ${locations.get(row.location_after) || ''}, ${row.area_after}` : ''}
                    {row.note ? ` · ${row.note}` : ''}
                  </span>
                  <span className='text-textSecondary text-xs'>
                    {users.get(row.actor_user_id || '') || ''} {formatWhen(row.created_at, timeZone)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className='text-textSecondary'>No history.</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default ContainerPage
