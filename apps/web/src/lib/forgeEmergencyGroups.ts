import type { Audience } from '@/lib/forgeEmergencyRules'
import { audienceWithinScope, cleanAudience, isUuid } from '@/lib/forgeEmergencyRules'
import { withGroups } from '@/lib/forgeMessagingRules'
import { groupsById } from '@/lib/forgeMessagingServer'

/**
 * Port slice 41: an alert's audience with its saved groups (the ones Messaging keeps). `picked` is what was chosen by
 * hand, `audience` adds everyone in the groups. The sender's scope is checked with the groups added, so a group can't
 * reach past it. A group that was archived since the page opened stops the send rather than quietly reaching fewer.
 */
export const alertAudience = async (
  organizationId: string,
  raw: unknown,
  locations: string[] | null
): Promise<{ picked: Audience; audience: Audience; groupIds: string[] } | { error: string }> => {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const groupIds = [...new Set((Array.isArray(input.groupIds) ? input.groupIds : []).map(String).filter(isUuid))]
  const clean = cleanAudience(input)

  if ('error' in clean && !groupIds.length) return { error: 'Pick at least one location, department, person or saved group, or send it to the whole company.' }

  const picked: Audience = 'error' in clean || (groupIds.length && clean.scope === 'company') ? { scope: 'targeted', locationIds: [], departmentIds: [], personnelIds: [] } : clean
  const found = groupIds.length ? await groupsById(organizationId, groupIds) : new Map()
  const groups = groupIds.map(id => found.get(id))

  if (groups.some(group => !group || group.archived_at)) return { error: 'A saved group you picked no longer exists. Reload the page and choose who it is for again.' }

  const audience = withGroups(picked, groups)
  const outOfScope = audienceWithinScope(audience, locations)

  return outOfScope ? { error: outOfScope } : { picked, audience, groupIds }
}
