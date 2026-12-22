import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import type { ImportType } from '@/lib/forgeImportRules'
import { IMPORT_TYPE_LABELS, IMPORT_TYPE_PERMISSION, IMPORT_TYPES, IMPORT_UPDATE_PERMISSION, PERSONAL_IMPORT_PERMISSION } from '@/lib/forgeImportRules'
import { tenantPermissionOrNull } from '@/lib/forgeLotoServer'

/**
 * Port slice 23: who may do what in the Import Center. The Import Center permissions are company-wide
 * (imports.view / run / approve / manage). Running an import also needs, company-wide, the permission the app's own
 * form checks for the records it writes (IMPORT_TYPE_PERMISSION), and updating existing people or vehicles needs their
 * edit permission too (IMPORT_UPDATE_PERMISSION).
 */

export const IMPORT_KEYS = {
  view: 'imports.view',
  run: 'imports.run',
  approve: 'imports.approve',
  manage: 'imports.manage'
} as const

type Access = { effective: EffectivePermission[] }

const grantOf = (access: Access, key: string) => access.effective.find(item => item.permissionKey === key && item.allowed) || null

/** A permission held for the whole company (imports write across locations). */
export const companyWideGrant = (access: Access, key: string) => {
  const grant = grantOf(access, key)

  return Boolean(grant) && (!grant!.scope || grant!.scope === 'organization')
}

/** Whether this person may see private personnel data (a file's birth dates, addresses, emergency contacts). */
export const maySeePersonalData = (access: Access) => companyWideGrant(access, 'personnel.view_sensitive') || companyWideGrant(access, PERSONAL_IMPORT_PERMISSION)

export const importRights = (access: Access) => {
  const run = companyWideGrant(access, IMPORT_KEYS.run)
  const approve = companyWideGrant(access, IMPORT_KEYS.approve)
  const manage = companyWideGrant(access, IMPORT_KEYS.manage)
  const view = run || approve || manage || companyWideGrant(access, IMPORT_KEYS.view)
  const create = Object.fromEntries(IMPORT_TYPES.map(type => [type, companyWideGrant(access, IMPORT_TYPE_PERMISSION[type])])) as Record<ImportType, boolean>

  const update = Object.fromEntries(
    IMPORT_TYPES.map(type => [type, create[type] && (!IMPORT_UPDATE_PERMISSION[type] || companyWideGrant(access, IMPORT_UPDATE_PERMISSION[type] as string))])
  ) as Record<ImportType, boolean>

  return { view, run, approve, manage, create, update, approveTraining: companyWideGrant(access, 'training.approve') }
}

export type ImportRights = ReturnType<typeof importRights>

/** The import types this person may run. */
export const runnableTypes = (rights: ImportRights) => (rights.run ? IMPORT_TYPES.filter(type => rights.create[type]) : [])

/** Why this person can't run an import of this type (with this duplicate mode), or null. */
export const runProblem = (rights: ImportRights, type: ImportType, duplicateMode: string = 'skip') => {
  if (!rights.run) return 'You do not have permission to run imports.'
  if (!rights.create[type]) return `Importing ${IMPORT_TYPE_LABELS[type].toLowerCase()} needs the company-wide ${IMPORT_TYPE_PERMISSION[type]} permission.`
  if (duplicateMode === 'update' && !rights.update[type]) return `Updating existing ${IMPORT_TYPE_LABELS[type].toLowerCase()} needs the company-wide ${IMPORT_UPDATE_PERMISSION[type]} permission.`

  return null
}

/** The signed-in person, their company and import rights, or null without any Import Center permission. */
export const importSession = async () => {
  for (const key of Object.values(IMPORT_KEYS)) {
    const context = await tenantPermissionOrNull(key)

    if (!context) continue
    const rights = importRights(context.access)

    if (!rights.view) continue

    return { organizationId: context.activeOrganization.id as string, userId: context.user.id as string, access: context.access, rights, context }
  }

  return null
}

export type ImportSession = NonNullable<Awaited<ReturnType<typeof importSession>>>
