import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { FieldNotAllowed, FieldScreenHeader } from '@/components/field/ops/FieldBits'
import { ModuleBlocked } from '@/components/field/modules/ModuleBits'
import { FieldMachineDefect } from '@/components/field/modules/ModuleForms'
import { fieldPage } from '@/lib/forgeField'
import { fieldMachineRights } from '@/lib/forgeFieldModules'
import { loadMachine, loadMachineSettings, loadSafeguards, rightsAt } from '@/lib/forgeMachineAccess'

export const metadata: Metadata = { title: 'Report a machine defect' }

/** Field slice F8a: report a machine or safeguard defect between inspections (slice 21's reportMachineDefect). */
const FieldMachineDefectPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await fieldPage()
  const rights = await fieldMachineRights(session)
  const machine = rights ? await loadMachine(session.organizationId, rights, (await params).id) : null

  if (!rights || !machine) notFound()
  const here = rightsAt(rights, machine.asset.location_id)

  if (!here.inspect && !here.manage) return <FieldNotAllowed title='Report a defect'>You don&apos;t have permission to report machine defects at this location.</FieldNotAllowed>
  const retired = Boolean(machine.asset.retired_at) || machine.asset.status === 'retired'
  const [settings, safeguards] = await Promise.all([loadMachineSettings(session.organizationId), loadSafeguards(session.organizationId, [machine.id])])

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title='Report a defect' back={{ href: `/field/machines/${machine.id}`, label: machine.asset.name }} description={`${machine.asset.name} · ${machine.asset.asset_number}`} />
      {retired ? <ModuleBlocked title='This machine is retired.' /> : (
        <FieldMachineDefect machineId={machine.id} safeguards={safeguards.map(guard => ({ id: guard.id, description: guard.description }))} criticalOutOfService={settings.critical_defect_out_of_service} />
      )}
    </div>
  )
}

export default FieldMachineDefectPage
