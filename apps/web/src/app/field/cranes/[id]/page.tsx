import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { FieldAction, FieldEmpty, FieldListRow, FieldSection } from '@/components/field/ops/FieldBits'
import { ModuleHeader, ModuleResult, oneParam } from '@/components/field/modules/ModuleBits'
import { companyTimeZone, latestShiftInspections, latestStatusChanges, listCraneDefects, loadCrane, loadInspection, rightsAt } from '@/lib/forgeCraneAccess'
import { craneSummary } from '@/lib/forgeCraneRules'
import { fieldPage } from '@/lib/forgeField'
import { lastCheckText, statusTone } from '@/lib/forgeFieldModuleRules'
import { fieldCraneRights } from '@/lib/forgeFieldModules'

export const metadata: Metadata = { title: 'Crane' }

/** Field slice F8a: one crane: whether it may be used, its last shift inspection, its open defects, and the checks. */
const FieldCrane = async ({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const session = await fieldPage()
  const { organizationId, userId } = session
  const rights = await fieldCraneRights(session)
  const crane = rights ? await loadCrane(organizationId, rights, (await params).id) : null

  if (!rights || !crane) notFound()

  const [latest, defects, changes, done, timeZone] = await Promise.all([
    latestShiftInspections(organizationId, [crane.id]),
    listCraneDefects({ organizationId, craneIds: [crane.id], openOnly: true }),
    latestStatusChanges(organizationId, [crane.asset_id]),
    loadInspection(organizationId, oneParam((await searchParams).done)),
    companyTimeZone(organizationId)
  ])

  const here = rightsAt(rights, crane.asset.location_id)
  const canCheck = here.inspect || here.manage
  const retired = Boolean(crane.asset.retired_at) || crane.asset.status === 'retired'
  const out = crane.asset.status === 'out_of_service'
  const result = done && done.crane_id === crane.id && done.performed_by_user_id === userId ? done : null

  return (
    <div className='flex flex-col gap-6'>
      <ModuleHeader
        back={{ href: '/field/cranes', label: 'Cranes' }}
        title={crane.asset.name}
        detail={`${crane.asset.asset_number} · ${craneSummary(crane)}`}
        status={retired ? 'retired' : crane.asset.status}
        statusLabel={retired ? 'Retired' : out ? 'OUT OF SERVICE — DO NOT USE' : 'In service'}
        tone={retired ? 'danger' : statusTone(crane.asset.status)}
        reason={out ? changes.get(crane.asset_id)?.reason : null}
      />
      {result ? (
        <ModuleResult tone={result.result === 'pass' ? 'good' : 'bad'} title={result.result === 'pass' ? 'Inspection passed' : 'Inspection failed'} result={result.result}>
          {result.took_out_of_service ? 'The crane is now OUT OF SERVICE. Do not use it.' : result.result === 'pass' ? 'OK to use.' : 'The defects were reported. Follow your supervisor’s direction before using it.'}
        </ModuleResult>
      ) : null}
      {canCheck && !retired ? (
        <div className='flex flex-col gap-3'>
          {out ? null : <FieldAction href={`/field/cranes/${crane.id}/inspect`} label='Shift inspection' description={lastCheckText(latest.get(crane.id), timeZone).text} primary data-field-check='inspect' />}
          <FieldAction href={`/field/cranes/${crane.id}/defect`} label='Report a defect' description='A critical defect takes it out of service.' data-field-check='defect' />
        </div>
      ) : (
        <FieldEmpty>{retired ? 'This crane is retired.' : `${lastCheckText(latest.get(crane.id), timeZone).text}. You don’t have permission to inspect cranes here.`}</FieldEmpty>
      )}
      <FieldSection title='Open defects' testId='field-crane-defects'>
        {defects.length ? (
          <ul className='flex flex-col gap-2'>
            {defects.map(defect => (
              <li key={defect.id}>
                <FieldListRow title={defect.item_label} detail={[defect.critical ? 'Critical' : null, defect.description].filter(Boolean).join(' · ')} data-field-defect={defect.item_label} />
              </li>
            ))}
          </ul>
        ) : (
          <FieldEmpty>No open defects.</FieldEmpty>
        )}
      </FieldSection>
    </div>
  )
}

export default FieldCrane
