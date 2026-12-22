import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { FieldNotAllowed, FieldScreenHeader } from '@/components/field/ops/FieldBits'
import { ModuleBlocked } from '@/components/field/modules/ModuleBits'
import { FieldDockCheck } from '@/components/field/modules/ModuleForms'
import { fieldPage } from '@/lib/forgeField'
import { fieldDock } from '@/lib/forgeFieldModules'
import type { LevelerType, Restraint } from '@/lib/forgeWarehouseRules'

export const metadata: Metadata = { title: 'Dock check' }

/** Field slice F8a: the dock check before a trailer is worked (slice 24's form and action; warehouse.inspect only, as there). */
const FieldDockCheckPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await fieldPage()
  const found = await fieldDock(session, (await params).id)

  if (!found) notFound()
  const { dock, here } = found

  if (!here.inspect) return <FieldNotAllowed title='Dock check'>You don&apos;t have permission to do dock checks at this location.</FieldNotAllowed>

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title='Dock check' back={{ href: `/field/warehouse/docks/${dock.id}`, label: `Door ${dock.door_number}` }} description={`Door ${dock.door_number}`} />
      {dock.status === 'out_of_service' ? (
        <ModuleBlocked title='This dock door is out of service.'>Don&apos;t work trailers here.</ModuleBlocked>
      ) : (
        <FieldDockCheck
          dockId={dock.id}
          dock={{ leveler_type: dock.leveler_type as LevelerType, restraint: dock.restraint as Restraint, has_lights: dock.has_lights, plate_capacity_lb: dock.plate_capacity_lb }}
        />
      )}
    </div>
  )
}

export default FieldDockCheckPage
