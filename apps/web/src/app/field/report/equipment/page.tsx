import type { Metadata } from 'next'

import FieldProblemPicker from '@/components/field/FieldProblemPicker'
import FieldProblemRunner from '@/components/field/FieldProblemRunner'
import { FieldEmpty, FieldScreenHeader } from '@/components/field/ops/FieldBits'
import { fieldPage } from '@/lib/forgeField'
import { listReportableEquipment, problemContext } from '@/lib/forgeFieldProblems'

export const metadata: Metadata = { title: 'Equipment problem' }

const one = (value: unknown) => (typeof value === 'string' && value ? value : null)

/**
 * Field slice F7b: report a problem with a piece of equipment: slice 10's scan issue report as a Field screen, so it
 * also works without a connection. `?code=` is a scanned QR code; `?asset=` is equipment picked from the list.
 */
const FieldEquipmentProblem = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const session = await fieldPage()
  const params = await searchParams
  const code = one(params.code)
  const assetId = one(params.asset)

  if (!code && !assetId) {
    return (
      <div className='flex flex-col gap-4'>
        <FieldScreenHeader title='Equipment problem' back={{ href: '/field/report', label: 'Report' }} description='Which equipment has the problem?' />
        <FieldProblemPicker equipment={await listReportableEquipment(session)} />
      </div>
    )
  }

  const found = await problemContext(session, { code, assetId })
  const back = { href: '/field/report/equipment', label: 'Equipment problem' }

  if ('error' in found) {
    return (
      <div className='flex flex-col gap-4' data-testid='field-problem-unavailable'>
        <FieldScreenHeader title='Equipment problem' back={back} />
        <FieldEmpty>{found.error}</FieldEmpty>
      </div>
    )
  }

  const { target, canMarkOutOfService } = found.context
  const out = (target.type === 'asset' || target.type === 'vehicle') && target.status === 'out_of_service'

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title='Report a problem' back={back} description={target.name} />
      {out ? <p className='rounded-lg border-2 border-red-600 p-3 text-sm font-semibold text-red-700'>This is already out of service. Do not use it. You can still report a problem.</p> : null}
      <FieldProblemRunner organizationId={session.organizationId} userId={session.userId} assetId={code ? null : assetId} code={code} name={target.name} noun={target.type === 'vehicle' ? 'vehicle' : 'equipment'} canMarkOutOfService={canMarkOutOfService} />
    </div>
  )
}

export default FieldEquipmentProblem
