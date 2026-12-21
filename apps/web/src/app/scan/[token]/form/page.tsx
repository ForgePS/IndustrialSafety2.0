import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import KioskFormFill from '@/components/forms/KioskFormFill'
import ScanPageShell from '@/components/scan/ScanPageShell'
import { kioskDisplaySchema } from '@/lib/forgeFormKiosk'
import { scanPath } from '@/lib/forgeScanRules'

import { submitScanFormAction } from './actions'
import { loadScanFormContext } from './context'

export const metadata: Metadata = { title: 'Fill in a form', robots: { index: false, follow: false } }
export const dynamic = 'force-dynamic'

/** The form of a form's QR sticker, filled in and signed with just an employee number, as in 1.0. */
const ScanFormPage = async ({ params }: { params: Promise<{ token: string }> }) => {
  const { token } = await params
  const context = await loadScanFormContext(token)

  // The menu says what is wrong with the sticker, or offers what it still can.
  if (!context) redirect(scanPath(token))

  const { qr, target, viewer, form, personnelId } = context

  if (!personnelId) redirect(viewer.kind === 'anonymous' ? `${scanPath(qr.token)}?next=form` : scanPath(qr.token))

  const name = viewer.kind === 'anonymous' ? '' : viewer.name

  return (
    <ScanPageShell qr={qr} target={target} viewer={viewer} title={form.version.title} back>
      {form.template.description ? <p className='text-textSecondary whitespace-pre-line'>{form.template.description}</p> : null}
      <KioskFormFill doneHref={scanPath(qr.token)} schema={kioskDisplaySchema(form.version.schema)} employeeName={name} submit={submitScanFormAction.bind(null, qr.token)} />
    </ScanPageShell>
  )
}

export default ScanFormPage
