import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { PestDeviceButtons } from '@/components/sanitation/ReportForms'
import { ActivityBadge, formatDateTime, SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { companyTimeZone, covers, loadArea, locationNames, rightsAt, userNameMap } from '@/lib/forgeSanitation'
import { listPestChecks, loadPestDevice, sanitationQrCodes } from '@/lib/forgeSanitationField'
import { DEVICE_TYPES, deviceDue, isUuid, PEST_FREQUENCIES, TARGET_PESTS } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'
import RecordLabelButton from '@/components/printing/RecordLabelButton'
import { PEST_DEVICE_DEFAULTS, pestDeviceLabel } from '@/lib/forgeModuleLabels'
import { getForgeQrScanUrl } from '@/lib/forgeQr'

export const metadata: Metadata = { title: 'Pest device' }

/** Port slice 30c: one pest device, its QR sticker and its check history. */
const PestDevicePage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await sanitationPage()
  const device = isUuid(id) ? await loadPestDevice(page.organizationId, id) : null

  if (!device || !rightsAt(page.rights, device.location_id).view) notFound()

  const [checks, qrs, locations, timeZone, area] = await Promise.all([
    listPestChecks({ organizationId: page.organizationId, grant: page.grant, deviceId: device.id }),
    sanitationQrCodes(page.organizationId, 'pest_device', device.id),
    locationNames(page.organizationId),
    companyTimeZone(page.organizationId),
    device.area_id ? loadArea(page.organizationId, device.area_id) : null
  ])

  const users = await userNameMap(checks.map(check => check.recorded_by))
  const active = !device.archived_at

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader
        title={`${device.device_number}: ${DEVICE_TYPES[device.device_type as keyof typeof DEVICE_TYPES] || device.device_type}`}
        description={[locations.get(device.location_id), area?.name, device.placement].filter(Boolean).join(' · ')}
      >
        {active ? (
          <PestDeviceButtons
            deviceId={device.id}
            canCheck={covers(page.rights.inspect, device.location_id)}
            canManage={covers(page.rights.manage, device.location_id)}
            hasQr={qrs.length > 0}
          />
        ) : null}
        {active ? (
          <RecordLabelButton
            module='sanitation'
            recordType='pest_device'
            items={[
              pestDeviceLabel(
                { ...device, device_type: DEVICE_TYPES[device.device_type as keyof typeof DEVICE_TYPES] || device.device_type },
                { location: [locations.get(device.location_id), area?.name].filter(Boolean).join(' · '), qr: qrs.find(qr => qr.status === 'active')?.token ? getForgeQrScanUrl(qrs.find(qr => qr.status === 'active')?.token as string) : null }
              )
            ]}
            defaultIncluded={PEST_DEVICE_DEFAULTS}
            note={qrs.length ? null : 'This device has no QR code yet. Create its QR code to put one on the label.'}
          />
        ) : null}
      </SanitationHeader>
      <SanitationTabs active='pests' />
      <dl className='grid gap-2 text-sm md:grid-cols-3'>
        <div>
          <dt className='text-textSecondary'>Target pest</dt>
          <dd>{TARGET_PESTS[device.target_pest as keyof typeof TARGET_PESTS]}</dd>
        </div>
        <div>
          <dt className='text-textSecondary'>Checked</dt>
          <dd>{PEST_FREQUENCIES[device.service_frequency as keyof typeof PEST_FREQUENCIES]}</dd>
        </div>
        <div>
          <dt className='text-textSecondary'>Vendor</dt>
          <dd>{device.vendor || '—'}</dd>
        </div>
        <div>
          <dt className='text-textSecondary'>Last checked</dt>
          <dd>{formatDateTime(device.last_checked_at, timeZone) || 'Never'}</dd>
        </div>
        <div>
          <dt className='text-textSecondary'>Next check</dt>
          <dd className={deviceDue(device) ? 'text-destructive font-medium' : ''} data-next-check>
            {formatDateTime(device.next_check_at, timeZone)}
            {deviceDue(device) ? ' (due)' : ''}
          </dd>
        </div>
        <div>
          <dt className='text-textSecondary'>Status</dt>
          <dd>{device.archived_at ? 'Removed' : device.status === 'active' ? 'Active' : 'Inactive'}</dd>
        </div>
      </dl>
      {device.notes ? <p className='text-sm whitespace-pre-wrap'>{device.notes}</p> : null}
      <section className='flex flex-col gap-2' data-qr-codes>
        <h2 className='text-lg font-semibold'>QR codes</h2>
        {qrs.length ? (
          qrs.map(qr => (
            <p key={qr.id} className='text-sm' data-qr={qr.qr_number}>
              <Link href={'/qr/' + qr.id} className='text-primary font-medium hover:underline'>
                {qr.qr_number}
              </Link>{' '}
              <span className='text-textSecondary'>
                · scanned {qr.scan_count} time{qr.scan_count === 1 ? '' : 's'}
              </span>
            </p>
          ))
        ) : (
          <p className='text-textSecondary text-sm'>No QR code yet. A sticker on the device lets the checker open its check form straight away.</p>
        )}
      </section>
      <section className='flex flex-col gap-2'>
        <h2 className='text-lg font-semibold'>Checks</h2>
        {checks.length ? (
          <ul className='flex flex-col gap-2 text-sm' data-pest-checks>
            {checks.map(check => (
              <li key={check.id} className='flex flex-wrap items-center gap-2'>
                <span className='text-textSecondary'>{formatDateTime(check.observed_at, timeZone)}</span>
                <ActivityBadge level={check.activity_level} />
                <span>
                  {[check.species, check.number_observed != null ? `${check.number_observed} seen` : null, check.nesting && 'nesting', check.product_exposure && 'product exposed', check.service_performed]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                <span className='text-textSecondary'>· {users.get(check.recorded_by || '')}</span>
                {check.finding_id ? (
                  <Link href={'/sanitation/findings/' + check.finding_id} className='text-primary hover:underline'>
                    Finding
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className='text-textSecondary text-sm'>Not checked yet.</p>
        )}
      </section>
    </div>
  )
}

export default PestDevicePage
