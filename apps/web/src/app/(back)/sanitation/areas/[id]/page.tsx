import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'

import { AreaQrButton } from '@/components/sanitation/ReportForms'
import {
  ComplianceBadge,
  ConcernStatusBadge,
  formatDateTime,
  SanitationHeader,
  SanitationTabs,
  SeverityBadge,
  SpillStatusBadge
} from '@/components/sanitation/SanitationBits'
import { companyTimeZone, covers, listFindings, listInspections, loadArea, loadZone, locationNames, rightsAt } from '@/lib/forgeSanitation'
import { CONCERN_FILTERS, listConcerns, listPestDevices, listSpills, sanitationQrCodes, SPILL_FILTERS } from '@/lib/forgeSanitationField'
import { AREA_TYPES, CONCERN_TYPES, deviceDue, isUuid } from '@/lib/forgeSanitationRules'
import type { AreaType } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'
import RecordLabelButton from '@/components/printing/RecordLabelButton'
import { SANITATION_AREA_DEFAULTS, sanitationAreaLabel } from '@/lib/forgeModuleLabels'
import { getForgeQrScanUrl } from '@/lib/forgeQr'

export const metadata: Metadata = { title: 'Sanitation area' }

/**
 * Port slice 30c: one sanitation area: what can be done there, its QR sticker, and its recent inspections, open
 * findings, spills, concerns and pest devices. The area's QR sticker opens the same actions on a phone.
 */
const AreaPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await sanitationPage()
  const area = isUuid(id) ? await loadArea(page.organizationId, id) : null

  if (!area || !rightsAt(page.rights, area.location_id).view) notFound()
  const can = rightsAt(page.rights, area.location_id)
  const report = can.inspect || can.clean || can.verify || can.manage
  const grant = { locations: [area.location_id as string] }

  const [zone, locations, timeZone, inspections, findings, spills, concerns, devices, qrs] = await Promise.all([
    area.zone_id ? loadZone(page.organizationId, area.zone_id) : null,
    locationNames(page.organizationId),
    companyTimeZone(page.organizationId),
    listInspections({ organizationId: page.organizationId, grant, areaId: area.id, limit: 10 }),
    listFindings({ organizationId: page.organizationId, grant, areaId: area.id, status: 'unresolved', limit: 50 }),
    listSpills(page.organizationId, grant, SPILL_FILTERS.open.statuses, 2000).then(rows => rows.filter(row => row.area_id === area.id)),
    listConcerns(page.organizationId, grant, CONCERN_FILTERS.open.statuses, 2000).then(rows => rows.filter(row => row.area_id === area.id)),
    listPestDevices(page.organizationId, grant).then(rows => rows.filter(row => row.area_id === area.id)),
    sanitationQrCodes(page.organizationId, 'sanitation_area', area.id)
  ])

  const actions = [
    can.inspect && { href: `/sanitation/inspections/new?area=${area.id}`, label: 'Inspect', key: 'inspect' },
    can.inspect && { href: `/sanitation/dust/new?area=${area.id}`, label: 'Measure dust', key: 'dust' },
    report && { href: `/sanitation/spills/new?area=${area.id}`, label: 'Report a spill', key: 'spill' },
    report && { href: `/sanitation/concerns/new?area=${area.id}`, label: 'Report a concern', key: 'concern' },
    can.inspect && { href: `/sanitation/pests/check?area=${area.id}`, label: 'Record pest activity', key: 'pest' },
    can.inspect && { href: `/sanitation/samples/new?area=${area.id}`, label: 'Record a sample', key: 'sample' }
  ].filter(Boolean) as { href: string; label: string; key: string }[]

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader
        title={area.name}
        description={[locations.get(area.location_id), zone ? `Zone ${zone.code ? zone.code + ': ' : ''}${zone.name}${zone.is_food_contact ? ' (food contact)' : ''}` : null, AREA_TYPES[area.area_type as AreaType], area.building]
          .filter(Boolean)
          .join(' · ')}
      >
        {covers(page.rights.manage, area.location_id) ? (
          <div className='flex flex-wrap gap-2'>
            <Button asChild variant='outline'>
              <Link href={`/sanitation/areas/${area.id}/edit`}>Edit</Link>
            </Button>
            {area.archived_at ? null : <AreaQrButton areaId={area.id} hasQr={qrs.length > 0} />}
          </div>
        ) : null}
        {area.archived_at ? null : (
          <RecordLabelButton
            module='sanitation'
            recordType='sanitation_location'
            items={[
              sanitationAreaLabel(
                { ...area, area_type: AREA_TYPES[area.area_type as AreaType] || area.area_type },
                { zone: zone ? (zone.code ? zone.code + ': ' : '') + zone.name : null, qr: qrs.find(qr => qr.status === 'active')?.token ? getForgeQrScanUrl(qrs.find(qr => qr.status === 'active')?.token as string) : null }
              )
            ]}
            defaultIncluded={SANITATION_AREA_DEFAULTS}
            note={qrs.length ? null : 'This area has no QR code yet. Create its QR code to put one on the label.'}
          />
        )}
      </SanitationHeader>
      <SanitationTabs active='areas' />
      {area.is_priority ? <p className='text-destructive text-sm'>Priority housekeeping area{area.priority_reason ? `: ${area.priority_reason}` : ''}</p> : null}
      {area.archived_at ? <p className='text-textSecondary text-sm'>This area is archived.</p> : null}
      {actions.length && !area.archived_at ? (
        <div className='flex flex-wrap gap-2' data-area-actions>
          {actions.map(action => (
            <Button key={action.key} asChild variant='outline' size='sm'>
              <Link href={action.href} data-area-action={action.key}>
                {action.label}
              </Link>
            </Button>
          ))}
        </div>
      ) : null}
      <section className='flex flex-col gap-2' data-qr-codes>
        <h2 className='text-lg font-semibold'>QR codes</h2>
        {qrs.length ? (
          qrs.map(qr => (
            <p key={qr.id} className='text-sm' data-qr={qr.qr_number}>
              <Link href={'/qr/' + qr.id} className='text-primary font-medium hover:underline'>
                {qr.qr_number}
              </Link>{' '}
              <span className='text-textSecondary'>
                · scanned {qr.scan_count} time{qr.scan_count === 1 ? '' : 's'} · open a QR code to print its sticker
              </span>
            </p>
          ))
        ) : (
          <p className='text-textSecondary text-sm'>No QR code yet. A sticker in the area opens inspection, dust, spill and concern forms on a phone.</p>
        )}
      </section>
      <section className='flex flex-col gap-2'>
        <h2 className='text-lg font-semibold'>Recent inspections</h2>
        {inspections.length ? (
          <ul className='flex flex-col gap-1 text-sm'>
            {inspections.map(row => (
              <li key={row.id} className='flex flex-wrap items-center gap-2'>
                <Link href={'/sanitation/inspections/' + row.id} className='text-primary hover:underline'>
                  {row.inspection_number}
                </Link>
                <span>{row.template_name}</span>
                <span className='text-textSecondary'>{formatDateTime(row.completed_at || row.started_at, timeZone)}</span>
                {row.status === 'completed' ? <ComplianceBadge status={row.compliance_status} /> : <span className='text-textSecondary'>in progress</span>}
              </li>
            ))}
          </ul>
        ) : (
          <p className='text-textSecondary text-sm'>No inspections yet.</p>
        )}
      </section>
      <section className='flex flex-col gap-2'>
        <h2 className='text-lg font-semibold'>Open findings</h2>
        {findings.length ? (
          <ul className='flex flex-col gap-1 text-sm'>
            {findings.map(row => (
              <li key={row.id} className='flex flex-wrap items-center gap-2'>
                <Link href={'/sanitation/findings/' + row.id} className='text-primary hover:underline'>
                  {row.finding_number}
                </Link>
                <SeverityBadge severity={row.severity} />
                <span>{row.title}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className='text-textSecondary text-sm'>None.</p>
        )}
      </section>
      {spills.length || concerns.length ? (
        <section className='flex flex-col gap-2'>
          <h2 className='text-lg font-semibold'>Open spills and concerns</h2>
          <ul className='flex flex-col gap-1 text-sm'>
            {spills.map(row => (
              <li key={row.id} className='flex flex-wrap items-center gap-2'>
                <Link href={'/sanitation/spills/' + row.id} className='text-primary hover:underline'>
                  {row.spill_number}
                </Link>
                <SpillStatusBadge status={row.status} />
                <span>{row.product}</span>
              </li>
            ))}
            {concerns.map(row => (
              <li key={row.id} className='flex flex-wrap items-center gap-2'>
                <Link href={'/sanitation/concerns/' + row.id} className='text-primary hover:underline'>
                  {row.concern_number}
                </Link>
                <ConcernStatusBadge status={row.status} />
                <span>{CONCERN_TYPES[row.concern_type as keyof typeof CONCERN_TYPES]}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {devices.length ? (
        <section className='flex flex-col gap-2'>
          <h2 className='text-lg font-semibold'>Pest devices</h2>
          <ul className='flex flex-col gap-1 text-sm'>
            {devices.map(device => (
              <li key={device.id} className='flex flex-wrap items-center gap-2'>
                <Link href={'/sanitation/pests/' + device.id} className='text-primary hover:underline'>
                  {device.device_number}
                </Link>
                <span>{device.placement}</span>
                {deviceDue(device) ? <span className='text-destructive'>check due</span> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  )
}

export default AreaPage
