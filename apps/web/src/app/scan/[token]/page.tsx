import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import ScanMenu from '@/components/scan/ScanMenu'
import ScanPageShell from '@/components/scan/ScanPageShell'
import ScanSmsSignup from '@/components/scan/ScanSmsSignup'
import AreaBriefing from '@/components/waypoint/AreaBriefing'
import { loadArea, loadAreaBriefing } from '@/lib/forgeWaypoint'
import { fieldSessionForScan } from '@/lib/forgeField'
import { fieldScanActions } from '@/lib/forgeFieldRules'
import { SMS_CONSENTS } from '@/lib/forgeMessagingRules'
import { optionalUserId } from '@/lib/platform/identity'
import { findQrTokenForLegacyToken } from '@/lib/forgeScanContext'
import { allowsEmployeeIdentification, scanMenuForViewer, scanPath } from '@/lib/forgeScanRules'

import { SCAN_NEXT_PATHS, loadScanMenuContext, scanNextPath } from './menuContext'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Scan', robots: { index: false, follow: false } }

/**
 * Port slice 10: the public scan menu (Industrial 1.0 scan-public-workspace). The QR token is the
 * authority; who may do what comes from the QR's access mode and action config and the viewer
 * (signed-in member, employee identified by number on this QR, or anonymous). The 'open' scan event
 * is logged once per page load by the menu itself, so server-action re-renders do not count again.
 */
const ScanMenuPage = async ({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ next?: string; menu?: string }> }) => {
  const [{ token }, { next, menu: showMenu }] = await Promise.all([params, searchParams])
  const context = await loadScanMenuContext(token)

  if (!context) {
    // A sticker printed by 1.0 carries 1.0's token: open the QR copied from it.
    const copied = await findQrTokenForLegacyToken(token)

    // A 1.0 sanitation label opened nothing for somebody signed in at another company, and still doesn't.
    if (copied) {
      const label = await loadScanMenuContext(copied)

      if (label && (label.target.type === 'sanitation_area' || label.target.type === 'pest_device') && label.viewer.kind === 'anonymous' && (await optionalUserId())) redirect('/q/unavailable')
    }

    // A 1.0 supply request station sticker (/safety-supplies/request/q/<token>) arrives with ?next=supply-request.
    redirect(copied ? (next && SCAN_NEXT_PATHS[next] ? scanNextPath(copied, next) : scanPath(copied)) : '/q/unavailable')
  }

  const { qr, target, viewer, actions } = context

  // The company's emergency text sign-up sticker opens its sign-up form, as in 1.0, for anyone who scans it.
  if (target.type === 'sms_signup') {
    return (
      <ScanPageShell qr={qr} target={target} viewer={viewer}>
        {qr.description ? <p className='text-textSecondary text-sm'>{qr.description}</p> : null}
        <ScanSmsSignup token={qr.token} consentText={SMS_CONSENTS.emergency.text} />
      </ScanPageShell>
    )
  }

  const anonymous = viewer.kind === 'anonymous'
  const canIdentify = anonymous && allowsEmployeeIdentification(qr.accessMode)
  const allowed = scanMenuForViewer(actions, viewer, qr.accessMode, qr.config)

  // 1.0 opened the procedure of a LOTO sticker at once (signed in or not); its page links back here with ?menu=1.
  if (target.type === 'loto_procedure' && !showMenu && !next && allowed.some(action => action.id === 'view_loto')) redirect(`/q/${qr.token}/loto`)

  // Field slice F2: in the Field app, equipment and locations open their Field pages.
  const field = await fieldSessionForScan(qr.organizationId, viewer.kind)
  const menu = field ? fieldScanActions(allowed, { ...target, token: qr.token }, field.view) : allowed

  // A sticker that opens its form directly: the employee number goes straight to the form, as in 1.0.
  const formDirect = target.type === 'form' && qr.config.formOnly && menu.some(action => action.id === 'fill_form' && action.locked === 'identify')
  const otherCompanyUser = anonymous && Boolean(await optionalUserId())

  // Waypoint Area Card: the "Before you enter" brief comes before the menu. Equipment details need an
  // employee number or a sign-in. The status light, PPE, hazards and emergency info are for anyone at the door,
  // unless the QR is set to signed-in users only.
  const showBriefing = target.type === 'area' && (!anonymous || qr.accessMode !== 'signed_in')
  const area = showBriefing ? await loadArea(qr.organizationId, target.id) : null
  const briefing = area ? await loadAreaBriefing(qr.organizationId, area, { detailed: !anonymous }) : null

  return (
    <ScanPageShell qr={qr} target={target} viewer={viewer}>
      {qr.description ? <p className='text-textSecondary text-sm'>{qr.description}</p> : null}
      {briefing ? <AreaBriefing {...briefing} /> : null}
      <ScanMenu
        token={qr.token}
        actions={menu}
        viewer={{ kind: viewer.kind, name: viewer.kind === 'anonymous' ? null : viewer.name }}
        canIdentify={canIdentify}
        signInRequired={anonymous && !canIdentify}
        otherCompanyUser={otherCompanyUser}
        initialNext={next && SCAN_NEXT_PATHS[next] ? next : formDirect ? 'form' : null}
      />
    </ScanPageShell>
  )
}

export default ScanMenuPage
