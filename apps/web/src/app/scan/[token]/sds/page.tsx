import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { Pictograms, SignalWordBadge } from '@/components/chemicals/ChemicalBadges'
import ScanPageShell from '@/components/scan/ScanPageShell'
import { appPath } from '@/lib/appPath'
import { formatDate } from '@/lib/forgeChemicalRules'
import { recordScanEvent, resolveScanViewer } from '@/lib/forgeScanContext'

import { loadScanSdsContext } from './data'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Safety data sheets', robots: { index: false, follow: false } }

/**
 * Port slice 22: the safety data sheets for the chemicals in use at the scanned location. Employees have a right to
 * them in their work area (1910.1200(g)(8)), so this is open to every viewer of the QR, signed in or not. It shows
 * nothing beyond the SDS index: product, manufacturer, signal word, pictograms and the sheet.
 */
const ScanSdsPage = async ({ params }: { params: Promise<{ token: string }> }) => {
  const { token } = await params
  const loaded = await loadScanSdsContext(token)

  if (loaded.kind === 'unavailable') redirect('/q/unavailable')
  const viewer = await resolveScanViewer(loaded.qr)

  if (loaded.kind === 'not_location') {
    return (
      <ScanPageShell qr={loaded.qr} target={loaded.target} viewer={viewer} title='Safety data sheets' back>
        <p className='rounded-lg border p-4 text-sm'>Safety data sheets are listed on the QR code for the work area.</p>
      </ScanPageShell>
    )
  }

  const { entries } = loaded

  // The scan log (the QR's scan history): who looked at the list, if they identified themselves.
  await recordScanEvent({ qr: loaded.qr, action: 'view_sds', viewer, recordType: 'location', recordId: loaded.target.locationId, metadata: { chemicals: entries.length } })

  return (
    <ScanPageShell qr={loaded.qr} target={loaded.target} viewer={viewer} title='Safety data sheets' back>
      <p className='text-textSecondary text-sm'>The chemicals in use here. Open a sheet for its hazards, protective equipment, first aid and spill steps.</p>
      {entries.length ? (
        <ul className='flex flex-col gap-3' data-testid='scan-sds-list'>
          {entries.map(entry => (
            <li key={entry.chemicalId} className='bg-card flex flex-col gap-2 rounded-lg border p-4' data-scan-sds={entry.productName}>
              <div className='flex flex-wrap items-center justify-between gap-2'>
                <div>
                  <p className='text-textPrimary text-lg font-semibold'>{entry.productName}</p>
                  {entry.manufacturer ? <p className='text-textSecondary text-sm'>{entry.manufacturer}</p> : null}
                </div>
                <SignalWordBadge word={entry.signalWord} />
              </div>
              <Pictograms pictograms={entry.pictograms} size={36} />
              {entry.sds ? (
                <a href={appPath(`/scan/${loaded.qr.token}/sds/${entry.sds.id}`)} target='_blank' rel='noreferrer' className='text-primary font-semibold underline' data-scan-sds-open>
                  Open the safety data sheet (revised {formatDate(entry.sds.revisionDate)})
                </a>
              ) : (
                <p className='text-sm text-red-700'>No safety data sheet on file. Ask your supervisor.</p>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className='text-textSecondary rounded-lg border p-6 text-center' data-testid='scan-sds-empty'>
          No chemicals are recorded in use here.
        </p>
      )}
    </ScanPageShell>
  )
}

export default ScanSdsPage
