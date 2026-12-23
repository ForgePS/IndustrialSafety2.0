'use server'

import { revalidatePath } from 'next/cache'
import { createServiceRoleClient } from '@repo/supabase/server'

import { assetWithinScope } from '@/lib/forgeAssets'
import { writeForgeAudit } from '@/lib/forgeAudit'
import { documentAccessFor, loadDocument } from '@/lib/forgeDocumentAccess'
import { documentsContextOrNull } from '@/lib/forgeDocumentLibraryServer'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

type Result = { error: string } | { message: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const db = () => createServiceRoleClient() as any

/** The equipment, when the signed-in user may edit it, with their Document Control access. */
const editableAsset = async (assetId: string) => {
  const context = await requireTenantPermission('assets_equipment.edit')
  const organizationId = context.activeOrganization.id

  if (!UUID.test(assetId)) return null
  const { data: asset } = await db().from('forge_assets').select('*').eq('organization_id', organizationId).eq('id', assetId).maybeSingle()

  if (!asset || asset.retired_at || !(await assetWithinScope({ organizationId, userId: context.user.id, scope: context.permission.scope, asset }))) return null
  const documents = await documentsContextOrNull()

  return documents ? { organizationId, userId: context.user.id, documents } : null
}

const record = async (organizationId: string, userId: string, assetId: string, type: 'document_linked' | 'document_unlinked', message: string, documentId: string) => {
  await db().from('forge_asset_activity').insert({ organization_id: organizationId, asset_id: assetId, activity_type: type, message, actor_user_id: userId, metadata: { document_id: documentId } })
  await writeForgeAudit({ actorUserId: userId, organizationId, action: `asset.${type}`, entityType: 'asset', entityId: assetId, afterValue: { document_id: documentId } })
  revalidatePath('/assets/' + assetId)
}

export const linkAssetDocument = async ({ assetId, documentId, role }: { assetId: string; documentId: string; role: string }): Promise<Result> => {
  const access = await editableAsset(assetId)

  if (!access) return { error: 'You can’t change documents on this equipment.' }
  const doc = UUID.test(documentId) ? await loadDocument(access.organizationId, documentId) : null

  if (!doc || doc.archived_at || doc.status === 'obsolete' || !(await documentAccessFor(access.documents, doc))) return { error: 'Choose a document from the list.' }
  const linkRole = String(role ?? '').replace(/\s+/g, ' ').trim()

  if (linkRole.length > 120) return { error: 'Keep what it is for to 120 characters.' }
  const { error } = await db().from('forge_asset_documents').insert({ organization_id: access.organizationId, asset_id: assetId, document_id: doc.id, link_role: linkRole || null, created_by: access.userId })

  if (error) return { error: error.code === '23505' ? 'That document is already on this equipment.' : 'Unable to link the document.' }
  await record(access.organizationId, access.userId, assetId, 'document_linked', `Document ${doc.document_number} linked.`, doc.id)

  return { message: 'Document linked.' }
}

export const unlinkAssetDocument = async ({ assetId, linkId }: { assetId: string; linkId: string }): Promise<Result> => {
  const access = await editableAsset(assetId)

  if (!access || !UUID.test(linkId)) return { error: 'You can’t change documents on this equipment.' }
  const { data: link } = await db().from('forge_asset_documents').select('id, document_id').eq('organization_id', access.organizationId).eq('asset_id', assetId).eq('id', linkId).maybeSingle()
  const doc = link ? await loadDocument(access.organizationId, link.document_id) : null

  if (!doc || !(await documentAccessFor(access.documents, doc))) return { error: 'That document is no longer on this equipment.' }
  const { error } = await db().from('forge_asset_documents').delete().eq('organization_id', access.organizationId).eq('id', link.id)

  if (error) return { error: 'Unable to remove the document.' }
  await record(access.organizationId, access.userId, assetId, 'document_unlinked', `Document ${doc.document_number} removed from this equipment.`, doc.id)

  return { message: 'Document removed from this equipment.' }
}
