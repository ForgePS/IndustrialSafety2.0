import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'

import { StationForm } from '@/components/supplies/StationForm'
import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import { covers } from '@/lib/forgeSupplyAccess'
import { loadStation } from '@/lib/forgeSupplyRequests'
import type { StationCatalogMode, StockDisplay } from '@/lib/forgeSupplyRules'
import { isUuid } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { stationFormData } from '../../stationFormData'

export const metadata: Metadata = { title: 'Edit request station' }

const EditStationPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await supplyPage()

  if (!isUuid(id)) notFound()
  const station = await loadStation(page.organizationId, id)

  if (!station || station.status === 'archived' || !covers(page.grant, station.location_id)) notFound()
  if (!covers(page.rights.manage, station.location_id)) redirect('/supplies/stations/' + station.id)
  const data = await stationFormData(page)

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader title={`Edit ${station.name}`} />
      <StationForm
        stationId={station.id}
        initial={{
          name: station.name,
          description: station.description || '',
          supply_location_id: station.supply_location_id,
          work_area: station.work_area || '',
          allow_contractors: station.allow_contractors,
          allow_custom_items: station.allow_custom_items,
          allow_urgent: station.allow_urgent,
          allow_notes: station.allow_notes,
          catalog_mode: station.catalog_mode as StationCatalogMode,
          category_ids: station.category_ids || [],
          item_ids: station.item_ids || [],
          stock_display: station.stock_display as StockDisplay,
          allow_out_of_stock: station.allow_out_of_stock,
          notify_user_ids: station.notify_user_ids || [],
          status: station.status === 'inactive' ? 'inactive' : 'active'
        }}
        {...data}
      />
    </div>
  )
}

export default EditStationPage
