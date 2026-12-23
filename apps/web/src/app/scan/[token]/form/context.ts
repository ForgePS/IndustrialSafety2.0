import { loadScanForm } from '@/lib/forgeFormKiosk'

import { findScanAction, loadScanMenuContext } from '../menuContext'

/**
 * The form of a form's own QR sticker, loaded fresh from the token on every page load and submit. personnelId is who
 * fills it in: the employee identified on this sticker, or a signed-in member linked to a personnel profile.
 */
export const loadScanFormContext = async (token: string) => {
  const context = await loadScanMenuContext(String(token || ''))

  if (!context || context.target.type !== 'form' || !findScanAction(context, 'fill_form')?.employeeHref) return null

  const form = await loadScanForm(context.qr.organizationId, context.qr.targetId)

  if (!form) return null

  return { ...context, form, personnelId: context.viewer.kind === 'anonymous' ? null : context.viewer.personnelId }
}
