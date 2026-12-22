import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { FieldEmpty } from '@/components/field/ops/FieldBits'
import { ModuleBlocked, ModuleHeader, ModuleResult } from '@/components/field/modules/ModuleBits'
import { FieldRiggingInspection } from '@/components/field/modules/ModuleForms'
import { listRiggingInspections, loadRigging, personnelForUser, riggingRightsAt } from '@/lib/forgeCraneAccess'
import { criteriaFor, formatLb, RIGGING_STATUS_LABELS, RIGGING_TYPES } from '@/lib/forgeCraneRules'
import { fieldPage } from '@/lib/forgeField'
import { statusTone } from '@/lib/forgeFieldModuleRules'
import { fieldCraneRights } from '@/lib/forgeFieldModules'

export const metadata: Metadata = { title: 'Rigging inspection' }

/**
 * Field slice F8a: one rigging item and its inspection (slice 20's recordRiggingInspection). Returning removed gear to
 * service needs the repair and proof test on record, so that stays on the full site.
 */
const FieldRiggingItem = async ({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const session = await fieldPage()
  const { organizationId, userId } = session
  const rights = await fieldCraneRights(session)
  const item = rights ? await loadRigging(organizationId, rights, (await params).id) : null

  if (!rights || !item) notFound()
  const here = riggingRightsAt(rights, item.location_id)
  const done = Boolean((await searchParams).done)
  const [own, last] = await Promise.all([personnelForUser(organizationId, userId), done ? listRiggingInspections(organizationId, item.id, 1) : Promise.resolve([])])
  const result = last[0]?.performed_by_user_id === userId ? last[0] : null
  const type = RIGGING_TYPES[item.item_type]?.label || item.item_type

  return (
    <div className='flex flex-col gap-6'>
      <ModuleHeader
        back={{ href: '/field/cranes/rigging', label: 'Rigging' }}
        title={item.tag_number}
        detail={[type, item.size, `WLL ${formatLb(item.wll_lb)}`].filter(Boolean).join(' · ')}
        status={item.status}
        statusLabel={item.status === 'in_service' ? RIGGING_STATUS_LABELS.in_service : `${RIGGING_STATUS_LABELS[item.status] || item.status} — DO NOT USE`}
        tone={item.status === 'in_service' ? 'default' : statusTone('removed')}
        reason={item.status === 'in_service' ? null : item.status_reason}
      />
      {result ? (
        <ModuleResult tone={result.result === 'pass' ? 'good' : 'bad'} title={result.result === 'pass' ? 'Inspection passed' : 'Inspection failed'} result={result.result}>
          {result.result === 'pass' ? 'OK to use within its rated load.' : 'Removed from service. Tag it and set it aside.'}
        </ModuleResult>
      ) : item.status !== 'in_service' ? (
        <ModuleBlocked title='Do not use this gear.'>It can only go back in service after a repair and a passing inspection recorded on the full site.</ModuleBlocked>
      ) : here.inspect || here.manage ? (
        <FieldRiggingInspection riggingId={item.id} criteria={criteriaFor(item.item_type)} own={own ? { id: own.id, name: own.name } : null} />
      ) : (
        <FieldEmpty>You don&apos;t have permission to inspect rigging here.</FieldEmpty>
      )}
    </div>
  )
}

export default FieldRiggingItem
