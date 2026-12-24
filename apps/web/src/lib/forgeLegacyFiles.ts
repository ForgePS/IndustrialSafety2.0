import { createServiceRoleClient } from '@repo/supabase/server'

import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { grantOf, scopeLocations } from '@/lib/forgeEmergency'
import { legacyGrant } from '@/lib/forgeLegacyAccess'
import type { LegacyGrant, LegacyModule } from '@/lib/forgeLegacyRecords'
import { LEGACY_MODULES, getLegacyRecord } from '@/lib/forgeLegacyRecords'
import { getTenantContext } from '@/lib/forgeTenantContext'
import { storage } from '@/lib/platform/storage'

/**
 * Port slice 47: files on records copied from 1.0 (forge_record_evidence, resource_type 'legacy_record'). As with other
 * records' files, a person needs to see the record and to have records.evidence.view where it is.
 */
const RESOURCE_TYPE = 'legacy_record'

export type LegacyFile = { id: string; file_name: string; content_type: string; size_bytes: number; description: string | null }

/** Where the person may open records' files: a list of locations, or null for all of them. */
const fileGrant = async (organizationId: string, userId: string, access: Awaited<ReturnType<typeof getEffectiveTenantAccess>>): Promise<LegacyGrant> => {
  const view = grantOf(access, 'records.evidence.view')

  // Someone who may open only their own records' files has none here: a 1.0 record is nobody's own.
  if (!view || !['organization', 'location', 'division'].includes(view.scope || '')) return null

  return { locations: await scopeLocations(organizationId, userId, view) }
}

const covers = (grant: LegacyGrant, locationId: string | null) => Boolean(grant) && (grant!.locations === null || Boolean(locationId && grant!.locations.includes(locationId)))

/** The files of a record the viewer was already allowed to open. */
export const listLegacyFiles = async (organizationId: string, record: { id: string; location_id: string | null }): Promise<LegacyFile[]> => {
  const { user } = await getTenantContext()

  if (!user) return []
  const grant = await fileGrant(organizationId, user.id, await getEffectiveTenantAccess({ organizationId, userId: user.id }))

  if (!covers(grant, record.location_id)) return []

  const { data, error } = await (createServiceRoleClient() as any)
    .from('forge_record_evidence')
    .select('id, file_name, content_type, size_bytes, description')
    .eq('organization_id', organizationId)
    .eq('resource_type', RESOURCE_TYPE)
    .eq('resource_id', record.id)
    .is('archived_at', null)
    .order('description')
    .order('id')

  if (error) throw new Error('Unable to load files from Forge 1.0: ' + error.message)

  return data || []
}

/** A short-lived address for one file, or null when there is none the person may open. */
export const legacyFileUrl = async (fileId: string) => {
  if (!/^[0-9a-f-]{36}$/i.test(fileId)) return null
  const { user, activeOrganization } = await getTenantContext()

  if (!user || !activeOrganization) return null
  const organizationId = activeOrganization.id
  const db = createServiceRoleClient() as any

  const { data: file } = await db
    .from('forge_record_evidence')
    .select('resource_id, file_name, storage_bucket, storage_path')
    .eq('organization_id', organizationId)
    .eq('resource_type', RESOURCE_TYPE)
    .eq('id', fileId)
    .is('archived_at', null)
    .maybeSingle()

  if (!file) return null
  const { data: found } = await db.from('forge_legacy_records').select('module').eq('organization_id', organizationId).eq('id', file.resource_id).maybeSingle()

  if (!found || !Object.hasOwn(LEGACY_MODULES, found.module)) return null
  const area = found.module as LegacyModule
  const access = await getEffectiveTenantAccess({ organizationId, userId: user.id })
  const record = await getLegacyRecord(organizationId, area, await legacyGrant(area, organizationId, user.id, access), file.resource_id)

  if (!record || !covers(await fileGrant(organizationId, user.id, access), record.location_id)) return null
  const { url } = await storage().createSignedUrl(file.storage_bucket, file.storage_path, 60, { downloadAs: file.file_name })

  return url || null
}
