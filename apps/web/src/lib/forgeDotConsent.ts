import { createServiceRoleClient } from '@repo/supabase/server'

import { loadPersonForScope, personWithinScope } from '@/lib/forgeDot'
import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { ownPersonnelIds } from '@/lib/forgeFormAccess'
import { isMvrConsentTemplateTitle } from '@/lib/forgeFormRules'

/**
 * Dates a company driver's MVR consent from a fully signed consent form, and logs it on their MVR history. Server only.
 *
 * Anyone who may fill out forms can type any employee number, so the form counts only when it was submitted by the
 * driver (signed in as themselves) or by someone with DOT edit on that driver. Returns whether it was recorded.
 */
export const recordMvrConsentForm = async ({ organizationId, submissionId, versionTitle }: { organizationId: string; submissionId: string; versionTitle: string }) => {
  if (!isMvrConsentTemplateTitle(versionTitle)) return false

  const supabase = createServiceRoleClient() as any

  const { data: submission } = await supabase
    .from('forge_form_submissions')
    .select('submission_number, status, subject_personnel_id, submitted_by')
    .eq('organization_id', organizationId)
    .eq('id', submissionId)
    .maybeSingle()

  if (submission?.status !== 'submitted' || !submission.subject_personnel_id || !submission.submitted_by) return false

  const personnelId: string = submission.subject_personnel_id
  const userId: string = submission.submitted_by

  const { data: driver } = await supabase
    .from('forge_dot_company_drivers')
    .select('id, mvr_consent_on')
    .eq('organization_id', organizationId)
    .eq('personnel_id', personnelId)
    .maybeSingle()

  if (!driver) return false

  if (!(await ownPersonnelIds(organizationId, userId)).includes(personnelId)) {
    const access = await getEffectiveTenantAccess({ organizationId, userId })
    const edit = access.effective.find(item => item.permissionKey === 'dot.edit')

    if (!edit?.allowed || !(await personWithinScope({ organizationId, userId, scope: edit.scope, person: await loadPersonForScope(personnelId) }))) return false
  }

  if (!driver.mvr_consent_on) {
    await supabase
      .from('forge_dot_company_drivers')
      .update({ mvr_consent_on: new Date().toISOString().slice(0, 10), updated_by: userId })
      .eq('organization_id', organizationId)
      .eq('id', driver.id)
      .is('mvr_consent_on', null)
  }

  // A signature cleared and signed again completes the form twice; it is one consent.
  const note = `Form ${submission.submission_number}`

  const { data: logged } = await supabase
    .from('forge_dot_mvr_events')
    .select('id')
    .eq('organization_id', organizationId)
    .eq('company_driver_id', driver.id)
    .eq('kind', 'consent_received')
    .eq('note', note)
    .limit(1)

  if (!logged?.length) {
    await supabase.from('forge_dot_mvr_events').insert({ organization_id: organizationId, company_driver_id: driver.id, kind: 'consent_received', note, actor_user_id: userId })
  }

  return true
}
