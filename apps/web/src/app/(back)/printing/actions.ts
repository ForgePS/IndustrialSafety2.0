'use server'

import { revalidatePath } from 'next/cache'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { starterElements, starterFields } from '@/lib/forgeLabelRender'
import { checkDraft, checkMedia, checkTemplateMeta, isUuid } from '@/lib/forgeLabelRules'
import { friendlyError, labelDb, loadMedia, PRINTING_KEYS, printingSession, rpc } from '@/lib/forgeLabels'
import type { PrintingSession } from '@/lib/forgeLabels'

/**
 * Port slice 32a: Labels & Printing actions. Each one checks printing.templates again, whatever the page showed; the
 * database keeps versions honest (one draft, publish archives the last, published never changes).
 */

type Result = { error?: string; message?: string; id?: string }

const NO_RIGHT = 'You do not have permission to manage label templates.'
const NOT_FOUND = "That template wasn't found."

const db = labelDb

const audit = (who: PrintingSession, action: string, entityType: string, entityId: string, afterValue: Record<string, unknown> | null) =>
  writeForgeAudit({ actorUserId: who.userId, organizationId: who.organizationId, action, entityType, entityId, afterValue })

const refresh = () => revalidatePath('/printing', 'layout')

/** The company's template; archived ones only when asked for (to restore them). */
const templateOwned = async (who: PrintingSession, id: unknown, includeArchived = false) => {
  if (!isUuid(id)) return null
  let query = db().from('forge_label_templates').select('id, code, name').eq('organization_id', who.organizationId).eq('id', id)

  if (!includeArchived) query = query.is('archived_at', null)
  const { data } = await query.maybeSingle()

  return data as { id: string; code: string; name: string } | null
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

/** A new template with a first draft: 1.0's starter elements on a 4×2 label, or the standard layout. */
export const createLabelTemplate = async (input: Record<string, unknown>): Promise<Result> => {
  const who = await printingSession(PRINTING_KEYS.templates)

  if (!who) return { error: NO_RIGHT }
  const meta = checkTemplateMeta(input)

  if (meta.error !== null) return { error: meta.error }
  const standard = input.layout === 'FIELDS'

  const { data: template, error } = await db()
    .from('forge_label_templates')
    .insert({ organization_id: who.organizationId, ...meta.value, created_by: who.userId, updated_by: who.userId })
    .select('id')
    .single()

  if (error) return { error: error.code === '23505' ? 'Another template already uses that code.' : friendlyError(error, 'Unable to create the template.') }

  const layout = standard
    ? { kind: 'FIELDS', brand: '', title: '{{title}}', subtitle: '{{subtitle}}', lines: [], qrPayload: '{{qr}}', caption: '', footerLines: ['{{date.current}}'] }
    : { kind: 'ELEMENTS', elements: starterElements() }

  const fields = standard
    ? [
        { key: 'title', type: 'string', label: 'Title', required: true, defaultValue: null },
        { key: 'subtitle', type: 'string', label: 'Subtitle', required: false, defaultValue: null },
        { key: 'qr', type: 'string', label: 'QR code', required: false, defaultValue: null }
      ]
    : starterFields()

  const { error: versionError } = await db().from('forge_label_template_versions').insert({
    organization_id: who.organizationId,
    template_id: template.id,
    version: 1,
    width_in: standard ? 4 : 4,
    height_in: standard ? 4 : 2,
    dpi: 300,
    layout,
    fields,
    created_by: who.userId
  })

  if (versionError) {
    await db().from('forge_label_templates').delete().eq('id', template.id)

    return { error: friendlyError(versionError, 'Unable to create the template.') }
  }

  await audit(who, 'label_template.created', 'label_template', template.id, { code: meta.value.code, name: meta.value.name })
  refresh()

  return { id: template.id, message: 'Template created.' }
}

/** Name, category, description and the on/off switch. The code stays as it was made. */
export const updateLabelTemplate = async (id: string, input: Record<string, unknown>): Promise<Result> => {
  const who = await printingSession(PRINTING_KEYS.templates)

  if (!who) return { error: NO_RIGHT }
  const template = await templateOwned(who, id)

  if (!template) return { error: NOT_FOUND }
  const meta = checkTemplateMeta({ ...input, code: template.code })

  if (meta.error !== null) return { error: meta.error }

  const { error } = await db()
    .from('forge_label_templates')
    .update({ name: meta.value.name, category: meta.value.category, description: meta.value.description, enabled: input.enabled !== false, updated_by: who.userId })
    .eq('id', id)

  if (error) return { error: friendlyError(error, 'Unable to save the template.') }
  await audit(who, 'label_template.updated', 'label_template', id, { name: meta.value.name, enabled: input.enabled !== false })
  refresh()

  return { message: 'Template saved.' }
}

/** Archive or restore a template; archived templates leave the lists and can't print. */
export const archiveLabelTemplate = async (id: string, archived: boolean): Promise<Result> => {
  const who = await printingSession(PRINTING_KEYS.templates)

  if (!who) return { error: NO_RIGHT }
  if (!(await templateOwned(who, id, true))) return { error: NOT_FOUND }

  const { error } = await db()
    .from('forge_label_templates')
    .update({ archived_at: archived ? new Date().toISOString() : null, updated_by: who.userId })
    .eq('id', id)

  if (error) return { error: friendlyError(error, 'Unable to change the template.') }
  await audit(who, archived ? 'label_template.archived' : 'label_template.restored', 'label_template', id, null)
  refresh()

  return { message: archived ? 'Template archived.' : 'Template restored.' }
}

/** Saves the draft's size, layout and fields. */
export const saveLabelDraft = async (templateId: string, input: Record<string, unknown>): Promise<Result> => {
  const who = await printingSession(PRINTING_KEYS.templates)

  if (!who) return { error: NO_RIGHT }
  if (!(await templateOwned(who, templateId))) return { error: NOT_FOUND }
  const checked = checkDraft(input)

  if (checked.error !== null) return { error: checked.error }

  const { data, error } = await db()
    .from('forge_label_template_versions')
    .update({
      width_in: checked.value.widthIn,
      height_in: checked.value.heightIn,
      dpi: checked.value.dpi,
      layout: checked.value.layout,
      fields: checked.value.fields
    })
    .eq('organization_id', who.organizationId)
    .eq('template_id', templateId)
    .eq('status', 'draft')
    .select('id')

  if (error) return { error: friendlyError(error, 'Unable to save the draft.') }
  if (!data?.length) return { error: 'This template has no draft. Start a new draft first.' }
  refresh()

  return { id: data[0].id, message: 'Draft saved.' }
}

export const newLabelDraft = async (templateId: string): Promise<Result> => {
  const who = await printingSession(PRINTING_KEYS.templates)

  if (!who) return { error: NO_RIGHT }
  if (!(await templateOwned(who, templateId))) return { error: NOT_FOUND }
  const { data, error } = await rpc('forge_label_new_draft', { p_template_id: templateId, p_user_id: who.userId }, 'Unable to start a draft.')

  if (error) return { error }
  await audit(who, 'label_template.draft_started', 'label_template', templateId, { version: data?.version })
  refresh()

  return { id: data?.id, message: 'Draft started.' }
}

export const publishLabelDraft = async (templateId: string): Promise<Result> => {
  const who = await printingSession(PRINTING_KEYS.templates)

  if (!who) return { error: NO_RIGHT }
  if (!(await templateOwned(who, templateId))) return { error: NOT_FOUND }
  const { data, error } = await rpc('forge_label_publish', { p_template_id: templateId, p_user_id: who.userId }, 'Unable to publish the draft.')

  if (error) return { error }
  await audit(who, 'label_template.published', 'label_template', templateId, { version: data?.version })
  refresh()

  return { id: data?.id, message: `Version ${data?.version} published.` }
}

export const discardLabelDraft = async (templateId: string): Promise<Result> => {
  const who = await printingSession(PRINTING_KEYS.templates)

  if (!who) return { error: NO_RIGHT }
  if (!(await templateOwned(who, templateId))) return { error: NOT_FOUND }

  const { count: others } = await db()
    .from('forge_label_template_versions')
    .select('id', { count: 'exact', head: true })
    .eq('template_id', templateId)
    .neq('status', 'draft')

  if (!others) return { error: "This is the template's only version. Archive the template instead." }

  const { data, error } = await db()
    .from('forge_label_template_versions')
    .delete()
    .eq('organization_id', who.organizationId)
    .eq('template_id', templateId)
    .eq('status', 'draft')
    .select('version')

  if (error) return { error: friendlyError(error, 'Unable to discard the draft.') }
  if (!data?.length) return { error: 'This template has no draft.' }
  await audit(who, 'label_template.draft_discarded', 'label_template', templateId, { version: data[0].version })
  refresh()

  return { message: 'Draft discarded.' }
}

// ---------------------------------------------------------------------------
// Media profiles
// ---------------------------------------------------------------------------

export const saveMediaProfile = async (id: string | null, input: Record<string, unknown>): Promise<Result> => {
  const who = await printingSession(PRINTING_KEYS.templates)

  if (!who) return { error: NO_RIGHT }
  const checked = checkMedia(input)

  if (checked.error !== null) return { error: checked.error }

  if (id) {
    if (!isUuid(id) || !(await loadMedia(who.organizationId, id))) return { error: "That media profile wasn't found." }
    const { error } = await db().from('forge_label_media_profiles').update({ ...checked.value, updated_at: new Date().toISOString() }).eq('id', id)

    if (error) return { error: error.code === '23505' ? 'Another media profile has that name.' : friendlyError(error, 'Unable to save the media profile.') }
    await audit(who, 'label_media.updated', 'label_media_profile', id, checked.value)
    refresh()

    return { id, message: 'Media profile saved.' }
  }

  const { data, error } = await db()
    .from('forge_label_media_profiles')
    .insert({ organization_id: who.organizationId, ...checked.value, created_by: who.userId })
    .select('id')
    .single()

  if (error) return { error: error.code === '23505' ? 'Another media profile has that name.' : friendlyError(error, 'Unable to save the media profile.') }
  await audit(who, 'label_media.created', 'label_media_profile', data.id, checked.value)
  refresh()

  return { id: data.id, message: 'Media profile added.' }
}

export const archiveMediaProfile = async (id: string, archived: boolean): Promise<Result> => {
  const who = await printingSession(PRINTING_KEYS.templates)

  if (!who) return { error: NO_RIGHT }
  if (!isUuid(id) || !(await loadMedia(who.organizationId, id))) return { error: "That media profile wasn't found." }

  const { error } = await db()
    .from('forge_label_media_profiles')
    .update({ archived_at: archived ? new Date().toISOString() : null, updated_at: new Date().toISOString() })
    .eq('id', id)

  if (error) return { error: error.code === '23505' ? 'Another media profile has that name.' : friendlyError(error, 'Unable to change the media profile.') }
  await audit(who, archived ? 'label_media.archived' : 'label_media.restored', 'label_media_profile', id, null)
  refresh()

  return { message: archived ? 'Media profile archived.' : 'Media profile restored.' }
}
