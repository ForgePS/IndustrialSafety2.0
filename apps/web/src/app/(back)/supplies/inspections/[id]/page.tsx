import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { Fact, ResultBadge, SupplyHeader, SupplyTabs, UnitStatusBadge } from '@/components/supplies/SupplyBadges'
import RecordEvidencePanel from '@/components/workflow/RecordEvidencePanel'
import { listRecordEvidence } from '@/lib/forgeEvidence'
import { covers, loadUnit, nameMaps, userNames } from '@/lib/forgeSupplyAccess'
import { listInspections, loadInspection } from '@/lib/forgeSupplyPurchasing'
import type { InspectionType, UnitCondition } from '@/lib/forgeSupplyRules'
import { formatDate, INSPECTION_TYPE_LABELS, isUuid, UNIT_CONDITION_LABELS } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { itemLabel } from '../../purchasingData'

export const metadata: Metadata = { title: 'Inspection' }

/**
 * Port slice 28c: one inspection record (kept as written), with the unit's other inspections. Slice 28f adds its photos
 * (record evidence, as 1.0 kept photos on an inspection), including those copied from 1.0.
 */
const InspectionPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await supplyPage()

  if (!isUuid(id)) notFound()
  const inspection = await loadInspection(page.organizationId, id)

  if (!inspection || !covers(page.grant, inspection.location_id)) notFound()

  const [unit, names, history, users, photos] = await Promise.all([
    loadUnit(page.organizationId, inspection.serial_id),
    nameMaps(page.organizationId),
    listInspections(page.organizationId, page.grant, { serialId: inspection.serial_id, limit: 25 }),
    userNames([inspection.inspector_user_id || '']),
    listRecordEvidence({
      organizationId: page.organizationId,
      resourceType: 'supply_inspection',
      resourceId: inspection.id
    })
  ])

  const inspector = inspection.inspector_personnel_id
    ? names.people.get(inspection.inspector_personnel_id)
    : inspection.inspector_name || users.get(inspection.inspector_user_id || '')

  const canInspect =
    unit && (covers(page.rights.inspect, unit.location_id) || covers(page.rights.stock, unit.location_id))

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title={`Inspection of ${unit?.asset_number || 'unit'}`}
        description={`${itemLabel(names, inspection.item_id, unit?.variant_id || null)} · ${formatDate(inspection.inspected_on)}`}
      >
        <ResultBadge result={inspection.result} />
        {canInspect && unit.status !== 'lost' && unit.status !== 'retired' ? (
          <Button asChild variant='outline'>
            <Link href={'/supplies/inspections/new?unit=' + unit.id}>Inspect again</Link>
          </Button>
        ) : null}
      </SupplyHeader>
      <SupplyTabs active='inspections' canManage={page.canCatalog} />
      <Card>
        <CardContent className='pt-6'>
          <dl className='grid gap-4 sm:grid-cols-4' data-inspection-details>
            <Fact label='Kind'>
              {INSPECTION_TYPE_LABELS[inspection.inspection_type as InspectionType] || inspection.inspection_type}
            </Fact>
            <Fact label='Inspector'>{inspector}</Fact>
            <Fact label='Condition'>
              {UNIT_CONDITION_LABELS[inspection.condition as UnitCondition] || inspection.condition}
            </Fact>
            <Fact label='Next inspection'>{formatDate(inspection.next_inspection_on)}</Fact>
            <Fact label='Unit before'>
              {inspection.status_before ? <UnitStatusBadge status={inspection.status_before} /> : null}
            </Fact>
            <Fact label='Unit after'>
              {inspection.status_after ? <UnitStatusBadge status={inspection.status_after} /> : null}
            </Fact>
            <Fact label='Item'>
              <Link href={'/supplies/items/' + inspection.item_id} className='text-primary hover:underline'>
                {names.items.get(inspection.item_id)?.name}
              </Link>
            </Fact>
          </dl>
          {inspection.deficiencies ? (
            <div className='mt-4'>
              <p className='text-textSecondary text-xs uppercase'>Deficiencies</p>
              <p className='whitespace-pre-wrap text-sm'>{inspection.deficiencies}</p>
            </div>
          ) : null}
          {inspection.corrective_action ? (
            <div className='mt-4'>
              <p className='text-textSecondary text-xs uppercase'>Corrective action</p>
              <p className='whitespace-pre-wrap text-sm'>{inspection.corrective_action}</p>
            </div>
          ) : null}
        </CardContent>
      </Card>
      <RecordEvidencePanel
        resourceType='supply_inspection'
        resourceId={inspection.id}
        evidence={photos}
        canUpload={Boolean(canInspect)}
      />
      {inspection.checklist.length ? (
        <Card>
          <CardHeader>
            <CardTitle className='text-lg'>Checklist</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className='flex flex-col gap-1 text-sm' data-checklist>
              {inspection.checklist.map((point, index) => (
                <li key={index} className={point.ok ? '' : 'text-destructive'}>
                  {point.ok ? '✓' : '✗'} {point.label}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}
      {history.length > 1 ? (
        <Card>
          <CardHeader>
            <CardTitle className='text-lg'>Other inspections of this unit</CardTitle>
          </CardHeader>
          <CardContent className='overflow-x-auto p-0'>
            <table className='w-full text-sm'>
              <tbody>
                {history
                  .filter(row => row.id !== inspection.id)
                  .map(row => (
                    <tr key={row.id} className='border-b last:border-0'>
                      <td className='px-3 py-2'>
                        <Link href={'/supplies/inspections/' + row.id} className='hover:underline'>
                          {formatDate(row.inspected_on)}
                        </Link>
                      </td>
                      <td className='px-3 py-2'>
                        {INSPECTION_TYPE_LABELS[row.inspection_type as InspectionType] || row.inspection_type}
                      </td>
                      <td className='px-3 py-2'>
                        <ResultBadge result={row.result} />
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      ) : null}
    </div>
  )
}

export default InspectionPage
