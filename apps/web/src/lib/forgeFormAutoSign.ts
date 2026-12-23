import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { autoSignedAnswers, planAutoSignature } from '@/lib/forgeFormRules'
import type { FormField } from '@/lib/forgeFormRules'
import { signerDisplayName } from '@/lib/forgeFormSigning'

/**
 * Automatic EHS Director signature (Forge 1.0's autoEhsSignature form setting). Server only.
 *
 * An EHS Director turns it on for a form, for their own saved signature (forge_saved_signatures, drawn on their
 * profile). Then each time the form is submitted with every employee signature signed, its EHS Director signature
 * fields (and the Supervisor's, if they chose that too) are signed with it, method 'automatic', with their printed name
 * and today's date where the form asks. It is used only while that person is an active member holding
 * forms.sign_director company-wide and has a saved signature; otherwise the form waits for a signature as usual.
 */

const db = () => createServiceRoleClient() as any

export const SAVED_SIGNATURE_PATTERN = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/
export const SAVED_SIGNATURE_MAX = 300_000

export type AutoSignatureSetting = { userId: string; enabledAt: string; includeSupervisor: boolean }

export const parseAutoSignature = (value: unknown): AutoSignatureSetting | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const userId = String(raw.user_id ?? '')
  const enabledAt = String(raw.enabled_at ?? '')

  return /^[0-9a-f-]{36}$/i.test(userId) && enabledAt ? { userId, enabledAt, includeSupervisor: raw.include_supervisor === true } : null
}

/** Whether this user may sign as the EHS Director anywhere in the company (forms.sign_director, company-wide). */
export const canSignDirectorCompanyWide = async (organizationId: string, userId: string) => {
  const access = await getEffectiveTenantAccess({ organizationId, userId })
  const grant = access.effective.find(item => item.permissionKey === 'forms.sign_director')

  return Boolean(grant?.allowed) && grant?.scope === 'organization'
}

export const loadSavedSignature = async (organizationId: string, userId: string): Promise<{ image: string; source: string; updatedAt: string } | null> => {
  const { data } = await db().from('forge_saved_signatures').select('image, source, updated_at').eq('organization_id', organizationId).eq('user_id', userId).maybeSingle()

  return data ? { image: data.image, source: data.source, updatedAt: data.updated_at } : null
}

/** The name they sign with, as when they sign in the app. */
const userName = signerDisplayName

/** The signer a form's setting names, when they may still sign with their saved signature; else null. */
export const loadAutoSigner = async (organizationId: string, setting: AutoSignatureSetting | null) => {
  if (!setting) return null

  const { data: member } = await db()
    .from('organization_memberships')
    .select('user_id')
    .eq('organization_id', organizationId)
    .eq('user_id', setting.userId)
    .eq('is_active', true)
    .maybeSingle()

  if (!member) return null

  const [saved, allowed] = await Promise.all([loadSavedSignature(organizationId, setting.userId), canSignDirectorCompanyWide(organizationId, setting.userId)])

  if (!saved || !allowed) return null

  return { userId: setting.userId, name: await userName(setting.userId), image: saved.image, includeSupervisor: setting.includeSupervisor }
}

/**
 * The answers to store for a form being submitted, with its automatic signature applied when the form has one and the
 * employee side has signed. `submitterUserId`: who is submitting in the app (null at a kiosk or QR sticker). The
 * director never signs as the Supervisor on a form they submit themselves.
 */
export const withAutoSignature = async ({
  organizationId,
  templateId,
  fields,
  answers,
  submitterUserId = null
}: {
  organizationId: string
  templateId: string
  fields: FormField[]
  answers: Record<string, unknown>
  submitterUserId?: string | null
}): Promise<{ answers: Record<string, unknown>; signedFieldIds: string[]; signerUserId: string | null }> => {
  const { data: template } = await db().from('forge_form_templates').select('auto_signature').eq('organization_id', organizationId).eq('id', templateId).maybeSingle()
  const setting = parseAutoSignature(template?.auto_signature)

  if (!setting) return { answers, signedFieldIds: [], signerUserId: null }

  const includeSupervisor = setting.includeSupervisor && setting.userId !== submitterUserId
  const ids = planAutoSignature(fields, answers, { includeSupervisor })

  if (!ids.length) return { answers, signedFieldIds: [], signerUserId: null }

  const signer = await loadAutoSigner(organizationId, setting)

  if (!signer) return { answers, signedFieldIds: [], signerUserId: null }

  return {
    answers: autoSignedAnswers(fields, answers, ids, { image: signer.image, name: signer.name, userId: signer.userId, at: new Date().toISOString() }),
    signedFieldIds: ids,
    signerUserId: signer.userId
  }
}

/** Audit row for a submission the automatic signature signed (after it is saved). */
export const auditAutoSignature = async ({ organizationId, submissionId, signedFieldIds, signerUserId }: { organizationId: string; submissionId: string; signedFieldIds: string[]; signerUserId: string | null }) => {
  if (!signedFieldIds.length) return

  await writeForgeAudit({
    actorUserId: signerUserId,
    organizationId,
    action: 'form_submission.auto_signed',
    entityType: 'form_submission',
    entityId: submissionId,
    afterValue: { field_ids: signedFieldIds, method: 'automatic' }
  })
}

// ---------------------------------------------------------------------------
// Settings: the form's setting and the person's saved signature
// ---------------------------------------------------------------------------

export type AutoSignatureState = {
  setting: (AutoSignatureSetting & { name: string; working: boolean }) | null

  /** The viewer may turn it on for their own signature. */
  canUseOwn: boolean
  hasOwnSignature: boolean
}

export const loadAutoSignatureState = async (organizationId: string, templateId: string, viewerUserId: string): Promise<AutoSignatureState> => {
  const { data: template } = await db().from('forge_form_templates').select('auto_signature').eq('organization_id', organizationId).eq('id', templateId).maybeSingle()
  const setting = parseAutoSignature(template?.auto_signature)
  const [canUseOwn, own, signer] = await Promise.all([canSignDirectorCompanyWide(organizationId, viewerUserId), loadSavedSignature(organizationId, viewerUserId), loadAutoSigner(organizationId, setting)])

  return {
    setting: setting ? { ...setting, name: signer?.name || (await userName(setting.userId)), working: Boolean(signer) } : null,
    canUseOwn,
    hasOwnSignature: Boolean(own)
  }
}

/**
 * Turns the setting on for the actor's own saved signature, or off. On: only an EHS Director (forms.sign_director,
 * company-wide) with a saved signature. Off: that director, or anyone who manages forms (the caller checks
 * forms.manage).
 */
export const setAutoSignature = async ({
  organizationId,
  actorUserId,
  templateId,
  on,
  includeSupervisor
}: {
  organizationId: string
  actorUserId: string
  templateId: string
  on: boolean
  includeSupervisor: boolean
}): Promise<{ ok: true } | { ok: false; error: string }> => {
  const { data: template } = await db().from('forge_form_templates').select('id, auto_signature').eq('organization_id', organizationId).eq('id', templateId).maybeSingle()

  if (!template) return { ok: false, error: 'Form not found.' }

  let next: Record<string, unknown> | null = null

  if (on) {
    if (!(await canSignDirectorCompanyWide(organizationId, actorUserId))) return { ok: false, error: 'Only an EHS Director who signs for the whole company can turn this on.' }
    if (!(await loadSavedSignature(organizationId, actorUserId))) return { ok: false, error: 'Save your signature on your profile first.' }
    next = { user_id: actorUserId, enabled_at: new Date().toISOString(), include_supervisor: includeSupervisor }
  }

  const { error } = await db().from('forge_form_templates').update({ auto_signature: next }).eq('organization_id', organizationId).eq('id', templateId)

  if (error) return { ok: false, error: 'Unable to save the setting.' }

  await writeForgeAudit({
    actorUserId,
    organizationId,
    action: on ? 'form_template.auto_signature_on' : 'form_template.auto_signature_off',
    entityType: 'form_template',
    entityId: templateId,
    beforeValue: { auto_signature: template.auto_signature ?? null },
    afterValue: { auto_signature: next }
  })

  return { ok: true }
}

export const saveSignature = async ({ organizationId, userId, image }: { organizationId: string; userId: string; image: string | null }): Promise<{ ok: true } | { ok: false; error: string }> => {
  if (image === null) {
    const { error } = await db().from('forge_saved_signatures').delete().eq('organization_id', organizationId).eq('user_id', userId)

    if (error) return { ok: false, error: 'Unable to remove your signature.' }
  } else {
    if (!SAVED_SIGNATURE_PATTERN.test(image) || image.length > SAVED_SIGNATURE_MAX) return { ok: false, error: 'Draw your signature again.' }

    const { error } = await db()
      .from('forge_saved_signatures')
      .upsert({ organization_id: organizationId, user_id: userId, image, source: 'drawn', updated_at: new Date().toISOString() }, { onConflict: 'organization_id,user_id' })

    if (error) return { ok: false, error: 'Unable to save your signature.' }
  }

  await writeForgeAudit({ actorUserId: userId, organizationId, action: image ? 'saved_signature.saved' : 'saved_signature.removed', entityType: 'saved_signature', entityId: userId })

  return { ok: true }
}
