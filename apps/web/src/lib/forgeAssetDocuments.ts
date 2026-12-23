import { createServiceRoleClient } from '@repo/supabase/server'

import { documentsContextOrNull, loadLibraryDocuments } from './forgeDocumentLibraryServer'

export type AssetDocument = { id: string; documentId: string; number: string; name: string; status: string; role: string | null }
export type AssetDocumentOption = { id: string; label: string }

/**
 * Port slice 40: the Document Control documents linked to a piece of equipment that the signed-in user may open, and,
 * to link more, the active documents they can. Null when they have no access to Document Control. The caller checks
 * access to the equipment.
 */
export const loadAssetDocuments = async (assetId: string, withOptions: boolean): Promise<{ linked: AssetDocument[]; options: AssetDocumentOption[] } | null> => {
  const context = await documentsContextOrNull()

  if (!context) return null

  const { data: links, error } = await (createServiceRoleClient() as any)
    .from('forge_asset_documents')
    .select('id, document_id, link_role')
    .eq('organization_id', context.activeOrganization.id)
    .eq('asset_id', assetId)
    .order('created_at')

  if (error) throw new Error('Unable to load documents for this equipment: ' + error.message)
  if (!links.length && !withOptions) return { linked: [], options: [] }

  const documents = new Map((await loadLibraryDocuments(context)).map(doc => [doc.id, doc]))

  const linked = (links as { id: string; document_id: string; link_role: string | null }[]).flatMap(link => {
    const doc = documents.get(link.document_id)

    return doc ? [{ id: link.id, documentId: doc.id, number: doc.document_number, name: doc.name, status: doc.status, role: link.link_role }] : []
  })

  const taken = new Set(linked.map(item => item.documentId))

  return {
    linked,
    options: withOptions ? [...documents.values()].filter(doc => doc.status !== 'obsolete' && !taken.has(doc.id)).map(doc => ({ id: doc.id, label: `${doc.document_number} · ${doc.name}` })) : []
  }
}
