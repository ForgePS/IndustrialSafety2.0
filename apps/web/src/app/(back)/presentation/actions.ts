'use server'

import { revalidatePath } from 'next/cache'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { hashPin, newShareToken, sha256Hex, walkthroughDb, walkthroughSession } from '@/lib/forgeWalkthrough'
import { settingsInput, shareInput } from '@/lib/forgeWalkthroughScript'

/**
 * Port slice 33: Executive Walkthrough actions. Each finds the person's rights again: presentation.manage for settings
 * and narration, presentation.share for links, presentation.view to record a walkthrough played. Writes go through the
 * database's functions, which check the same limits.
 */

type Result = { error?: string; message?: string; path?: string }

const NO_RIGHT = 'You do not have permission to do that.'

const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)

/** A message the database's functions raise for people (codes 22023 and P0002); anything else stays generic. */
const ownMessage = (error: { code?: string; message?: string } | null) =>
  error && (error.code === '22023' || error.code === 'P0002') ? error.message || null : null

const refresh = () => revalidatePath('/presentation', 'layout')

export const saveWalkthroughSettings = async (input: Record<string, unknown>): Promise<Result> => {
  const who = await walkthroughSession('presentation.manage')

  if (!who) return { error: NO_RIGHT }
  const checked = settingsInput(input || {})

  if ('error' in checked) return { error: checked.error }

  const { data, error } = await walkthroughDb().rpc('forge_walkthrough_save_settings', {
    p_organization_id: who.organizationId,
    p_user_id: who.userId,
    p_settings: checked.value
  })

  if (error || !data) return { error: ownMessage(error) || 'Unable to save the settings. Try again.' }

  await writeForgeAudit({
    actorUserId: who.userId,
    organizationId: who.organizationId,
    action: 'presentation.settings_saved',
    entityType: 'forge_walkthrough_settings',
    entityId: who.organizationId,
    afterValue: { ...checked.value, scene_overrides: Object.keys(checked.value.scene_overrides as object) }
  })
  refresh()

  return { message: 'Walkthrough settings saved.' }
}

/** Makes a public link. The token is returned once, as its path; only its SHA-256 is kept. */
export const createShareLink = async (input: Record<string, unknown>): Promise<Result> => {
  const who = await walkthroughSession('presentation.share')

  if (!who) return { error: NO_RIGHT }
  const checked = shareInput(input || {})

  if ('error' in checked) return { error: checked.error }
  const token = newShareToken()
  const expiresAt = new Date(Date.now() + checked.days * 86400000).toISOString()

  const { data, error } = await walkthroughDb().rpc('forge_walkthrough_create_share_link', {
    p_organization_id: who.organizationId,
    p_user_id: who.userId,
    p_token_hash: sha256Hex(token),
    p_label: checked.label,
    p_expires_at: expiresAt,
    p_pin_hash: checked.pin ? await hashPin(checked.pin) : null,
    p_allow_chapter_navigation: checked.chapters
  })

  if (error || !data) return { error: ownMessage(error) || 'Unable to make the link. Try again.' }

  await writeForgeAudit({
    actorUserId: who.userId,
    organizationId: who.organizationId,
    action: 'presentation.share_created',
    entityType: 'forge_walkthrough_share_links',
    entityId: data.id,
    afterValue: { label: checked.label, expires_at: expiresAt, pin: !!checked.pin, chapters: checked.chapters }
  })
  refresh()

  return { message: 'Link made. Copy it now: it is shown only once.', path: (process.env.BASEPATH || '') + '/walkthrough/' + token }
}

export const revokeShareLink = async (id: unknown): Promise<Result> => {
  const who = await walkthroughSession('presentation.share')

  if (!who) return { error: NO_RIGHT }
  if (!isUuid(id)) return { error: 'Share link not found.' }

  const { data, error } = await walkthroughDb().rpc('forge_walkthrough_revoke_share_link', {
    p_organization_id: who.organizationId,
    p_link_id: id,
    p_user_id: who.userId
  })

  if (error || !data) return { error: ownMessage(error) || 'Unable to revoke the link. Try again.' }

  await writeForgeAudit({
    actorUserId: who.userId,
    organizationId: who.organizationId,
    action: 'presentation.share_revoked',
    entityType: 'forge_walkthrough_share_links',
    entityId: id,
    afterValue: { revoked_at: data.revoked_at }
  })
  refresh()

  return { message: 'Link revoked. It no longer opens.' }
}

/** Records a walkthrough started or finished in the app, for the studio's counts. */
export const recordWalkthroughEvent = async (kind: unknown, sceneCount: unknown): Promise<Result> => {
  const who = await walkthroughSession('presentation.view')

  if (!who) return { error: NO_RIGHT }
  if (kind !== 'started' && kind !== 'completed') return { error: 'Unknown event.' }
  const count = Number(sceneCount)

  await walkthroughDb()
    .from('forge_walkthrough_events')
    .insert({
      organization_id: who.organizationId,
      kind,
      user_id: who.userId,
      scene_count: Number.isInteger(count) && count >= 0 && count <= 500 ? count : null
    })

  return {}
}
