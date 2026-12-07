import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { StationForm } from '@/components/supplies/StationForm'
import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { stationFormData } from '../stationFormData'

export const metadata: Metadata = { title: 'Add request station' }

const NewStationPage = async ({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) => {
  const params = await searchParams
  const page = await supplyPage()

  if (!page.rights.manage) redirect('/supplies/stations')
  const data = await stationFormData(page)

  const room =
    typeof params.room === 'string' && data.rooms.some(option => option.id === params.room)
      ? params.room
      : data.rooms.length === 1
        ? data.rooms[0].id
        : ''

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader title='Add request station' description='The station gets its QR code when it is added.' />
      <StationForm
        initial={{
          name: '',
          description: '',
          supply_location_id: room,
          work_area: '',
          allow_contractors: false,
          allow_custom_items: false,
          allow_urgent: true,
          allow_notes: true,
          catalog_mode: 'requestable',
          category_ids: [],
          item_ids: [],
          stock_display: 'availability',
          allow_out_of_stock: true,
          notify_user_ids: [],
          status: 'active'
        }}
        {...data}
      />
    </div>
  )
}

export default NewStationPage
