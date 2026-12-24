import Link from 'next/link'

import FieldFrame from '@/components/field/FieldFrame'
import { fieldSessionForScan } from '@/lib/forgeField'

import { VEHICLE_STATUS_LABELS } from '@/lib/forgeFleetRules'
import { lotoNotApprovedNotice } from '@/lib/forgeLotoRules'
import type { ScanQr, ScanTarget } from '@/lib/forgeScanContext'
import type { ScanViewer } from '@/lib/forgeScanRules'
import { scanPath } from '@/lib/forgeScanRules'

/** Port slice 24: rack and dock-door statuses. */
const WAREHOUSE_STATUS_LABELS: Record<string, string> = { in_service: 'In service', restricted: 'Restricted: amber damage', out_of_service: 'Out of service', removed: 'Removed' }

/** Port slice 25: production line statuses. */
const MFG_STATUS_LABELS: Record<string, string> = { active: 'Running', safety_hold: 'SAFETY HOLD — DO NOT RUN', idle: 'Idle', archived: 'Retired' }

const STATUS_LABELS: Record<string, string> = {
  active: 'In service',
  out_of_service: 'Out of service',
  maintenance: 'In maintenance',
  reserved: 'Reserved',
  retired: 'Retired'
}

/**
 * Port slice 10: the frame for every public scan page (/scan/<token>/...). Mobile first, no app chrome:
 * company, what was scanned (with the asset's service status), who is using it, then the page.
 *
 * Field slice F2: a signed-in member who may use the Field app gets the page inside the Field app's frame instead.
 */
const ScanPageShell = async ({
  qr,
  target,
  viewer,
  title,
  back = false,
  children
}: {
  qr: ScanQr
  target: ScanTarget
  viewer: ScanViewer

  /** Page heading below the header; omitted on the menu itself. */
  title?: string

  /** Show a "Back to scan menu" link. */
  back?: boolean
  children: React.ReactNode
}) => {
  const warehouse = target.type === 'warehouse_rack' || target.type === 'warehouse_dock'
  const line = target.type === 'mfg_line'
  const hasStatus = target.type === 'asset' || target.type === 'vehicle' || warehouse || line
  const outOfService = hasStatus && (target.status === 'out_of_service' || target.status === 'safety_hold')
  const statusLabels: Record<string, string> = target.type === 'vehicle' ? VEHICLE_STATUS_LABELS : warehouse ? WAREHOUSE_STATUS_LABELS : line ? MFG_STATUS_LABELS : STATUS_LABELS

  const field = await fieldSessionForScan(qr.organizationId, viewer.kind)

  // Inside the Field frame, which has its own <main>.
  const Wrapper = field ? 'div' : 'main'

  const page = (
    <Wrapper className={field ? undefined : 'bg-background min-h-screen px-4 py-6'} data-scan-page={qr.qrNumber} data-scan-field={field ? 'true' : undefined}>
      <div className='mx-auto flex w-full max-w-xl flex-col gap-4'>
        <header className={'rounded-lg p-4 text-white ' + (outOfService ? 'bg-red-600' : 'bg-slate-800')} data-testid='scan-header'>
          <p className='text-xs font-semibold uppercase tracking-wide opacity-90'>{qr.organizationName}</p>
          <h1 className='text-2xl font-extrabold' data-testid='scan-target-name'>
            {target.name}
          </h1>
          <p className='mt-1 text-sm opacity-90'>
            {target.type === 'asset' || target.type === 'vehicle'
              ? [target.type === 'vehicle' ? 'Vehicle ' + target.number : target.number, target.locationName].filter(Boolean).join(' · ')
              : target.type === 'location'
                ? 'Location'
                : warehouse
                  ? [target.type === 'warehouse_rack' ? 'Rack' : 'Dock door', target.locationName].filter(Boolean).join(' · ')
                  : line
                    ? ['Production line', target.locationName].filter(Boolean).join(' · ')
                    : target.type === 'supply_station'
                      ? ['Safety supply requests', target.roomName, target.locationName].filter(Boolean).join(' · ')
                      : target.type === 'area'
                        ? ['Area', target.code, target.locationName].filter(Boolean).join(' · ')
                        : target.type === 'sanitation_area'
                          ? ['Sanitation area', target.zoneName, target.locationName].filter(Boolean).join(' · ')
                          : target.type === 'pest_device'
                            ? ['Pest device ' + target.number, target.locationName].filter(Boolean).join(' · ')
                            : target.type === 'loto_procedure'
                              ? ['LOTO procedure ' + target.number, lotoNotApprovedNotice(target.status)?.title, target.locationName]
                                  .filter(Boolean)
                                  .join(' · ')
                              : target.type === 'unassigned'
                                ? target.locationName
                                : target.type === 'sms_signup'
                                  ? 'Emergency text alerts'
                                  : 'Form'}
            {' · '}
            {qr.qrNumber}
          </p>
          {hasStatus ? (
            <p className='mt-2 inline-block rounded bg-white/20 px-2 py-0.5 text-sm font-bold' data-testid='scan-asset-status' data-status={target.status}>
              {target.status === 'out_of_service' ? 'OUT OF SERVICE — DO NOT USE' : statusLabels[target.status] || target.status}
            </p>
          ) : null}
          {line && target.status === 'safety_hold' && target.holdReason ? (
            <p className='mt-2 text-sm font-semibold' data-testid='scan-hold-reason'>
              {target.holdReason}
            </p>
          ) : null}
        </header>

        {/* The sign-up sticker asks each person who they are on its own form. */}
        {target.type === 'sms_signup' ? null : (
          <p className='text-textSecondary text-sm' data-testid='scan-viewer' data-viewer={viewer.kind}>
            {viewer.kind === 'anonymous' ? 'Not identified.' : `Using as ${viewer.name}${viewer.kind === 'user' ? ' (signed in)' : ' (employee number)'}.`}
          </p>
        )}

        {back ? (
          <Link href={scanPath(qr.token)} className='text-primary text-sm font-semibold'>
            ← Back to scan menu
          </Link>
        ) : null}

        {title ? <h2 className='text-textPrimary text-xl font-bold'>{title}</h2> : null}

        {children}
      </div>
    </Wrapper>
  )

  return field ? <FieldFrame session={field}>{page}</FieldFrame> : page
}

export default ScanPageShell
