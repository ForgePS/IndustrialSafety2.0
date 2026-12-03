import { CHEMICAL_KEYS, chemicalRights } from '@/lib/forgeChemicalAccess'
import type { ChemicalRights } from '@/lib/forgeChemicalAccess'
import { tenantPermissionOrNull } from '@/lib/forgeLotoServer'

/** Port slice 22: the signed-in person and their chemical rights for route handlers, or null without any chemical permission. */
export const chemicalSession = async () => {
  for (const key of Object.values(CHEMICAL_KEYS)) {
    const context = await tenantPermissionOrNull(key)

    if (!context) continue
    const organizationId = context.activeOrganization.id as string
    const userId = context.user.id as string

    return { organizationId, userId, rights: await chemicalRights(organizationId, userId, context.access) }
  }

  return null
}

/** Who may add an SDS: inventory keepers, approvers and managers, or the requester of a still-requested chemical. */
export const mayAddSds = (rights: ChemicalRights, userId: string, chemical: { status: string; requested_by: string | null }) =>
  Boolean(rights.inventory || rights.approve || rights.manage) || (chemical.status === 'requested' && chemical.requested_by === userId && Boolean(rights.request))
