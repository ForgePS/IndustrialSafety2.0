import { notFound, redirect } from 'next/navigation'

import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { getTenantScopeAssignments } from '@/lib/forgeScope'
import { getTenantContext } from '@/lib/forgeTenantContext'

/**
 * Port slice 26: who may do what in Messaging.
 *
 * - use: take part in conversations. Which ones is decided by membership alone (forge_msg_access); no permission, role
 *   or platform account opens anyone else's.
 * - announce: write, schedule and send announcements, for the whole company or for the person's own locations.
 * - manage: groups, templates, text message consents and settings. These are company-wide, so a grant for only some
 *   locations doesn't count. It opens no conversations and sends nothing.
 *
 * Anyone in the company can open the announcements sent to them and change their own preferences and consents, so the
 * session has no required permission; each page and action checks the one it needs. With the feature off there is no
 * session at all.
 */

type Access = { effective: EffectivePermission[] }

/** null = the whole company; a list = only these locations. */
export type Grant = { locations: string[] | null }

export const MSG_FEATURE = 'messaging'
export const MSG_BUCKET = 'forge-messaging' as const
export const MSG_KEYS = { use: 'messaging.use', announce: 'messaging.announce', manage: 'messaging.manage' } as const

const grantOf = (access: Access, key: string) => access.effective.find(item => item.permissionKey === key && item.allowed) || null

export const messagingOn = (access: Access) => access.effective.some(item => item.featureKey === MSG_FEATURE && item.featureAvailable)

/** With strict, a failed query throws instead of reading as "no locations". */
export const msgRights = async (organizationId: string, userId: string, access: Access, { strict = false } = {}) => {
  const announce = grantOf(access, MSG_KEYS.announce)
  let grant: Grant | null = null

  if (announce?.scope === 'organization') grant = { locations: null }
  else if (announce) grant = { locations: ((await getTenantScopeAssignments({ organizationId, userId, strict })).locationIds || []) as string[] }

  return { use: Boolean(grantOf(access, MSG_KEYS.use)), manage: grantOf(access, MSG_KEYS.manage)?.scope === 'organization', announce: grant }
}

export type MsgRights = Awaited<ReturnType<typeof msgRights>>

/** The signed-in member and their messaging rights, for actions and routes. Null without an active company or the feature. */
export const msgSession = async () => {
  const context = await getTenantContext()

  if (!context.user || !context.activeOrganization) return null
  const organizationId = context.activeOrganization.id
  const userId = context.user.id as string
  const access = await getEffectiveTenantAccess({ organizationId, userId })

  if (!messagingOn(access)) return null

  return { organizationId, userId, organizationName: context.activeOrganization.name, rights: await msgRights(organizationId, userId, access) }
}

export type MsgSession = NonNullable<Awaited<ReturnType<typeof msgSession>>>

/** For pages: the session, or a redirect when the person can't use this part. */
export const msgPage = async (right?: 'announce' | 'manage') => {
  const who = await msgSession()

  if (!who) redirect('/dashboard')
  if (right && !who.rights[right]) redirect('/messaging/announcements')

  return who
}

/** For a conversation's page: anyone who can't use conversations gets the same 404 as someone who isn't in it. */
export const conversationPage = async () => {
  const who = await msgSession()

  if (!who?.rights.use) notFound()

  return who
}

/** For actions and routes on conversations. */
export const conversationSession = async () => {
  const who = await msgSession()

  return who?.rights.use ? who : null
}
