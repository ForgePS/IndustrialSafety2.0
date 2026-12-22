import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { FieldNotAllowed, FieldScreenHeader } from '@/components/field/ops/FieldBits'
import { ModuleBlocked } from '@/components/field/modules/ModuleBits'
import { FieldCraneDefect } from '@/components/field/modules/ModuleForms'
import { loadCrane, loadCraneSettings, rightsAt } from '@/lib/forgeCraneAccess'
import { fieldPage } from '@/lib/forgeField'
import { fieldCraneRights } from '@/lib/forgeFieldModules'

export const metadata: Metadata = { title: 'Report a crane defect' }

/** Field slice F8a: report a crane defect between inspections (slice 20's reportCraneDefect). */
const FieldCraneDefectPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await fieldPage()
  const rights = await fieldCraneRights(session)
  const crane = rights ? await loadCrane(session.organizationId, rights, (await params).id) : null

  if (!rights || !crane) notFound()
  const here = rightsAt(rights, crane.asset.location_id)

  if (!here.inspect && !here.manage) return <FieldNotAllowed title='Report a defect'>You don&apos;t have permission to report crane defects at this location.</FieldNotAllowed>
  const retired = Boolean(crane.asset.retired_at) || crane.asset.status === 'retired'
  const settings = await loadCraneSettings(session.organizationId)

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title='Report a defect' back={{ href: `/field/cranes/${crane.id}`, label: crane.asset.name }} description={`${crane.asset.name} · ${crane.asset.asset_number}`} />
      {retired ? <ModuleBlocked title='This crane is retired.' /> : <FieldCraneDefect craneId={crane.id} criticalOutOfService={settings.critical_defect_out_of_service} />}
    </div>
  )
}

export default FieldCraneDefectPage
