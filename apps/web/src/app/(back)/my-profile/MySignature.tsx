import { loadSavedSignature } from '@/lib/forgeFormAutoSign'
import { getTenantContext } from '@/lib/forgeTenantContext'

import MySignatureClient from './MySignatureClient'

/**
 * The person's saved signature in their active company. Forms an EHS Director sets to sign automatically use theirs
 * (forgeFormAutoSign.ts), as 1.0 used the signature saved on the director's personnel record.
 */
const MySignature = async () => {
  const context = await getTenantContext()

  if (!context.user || !context.activeOrganization || context.supportSession) return null

  const saved = await loadSavedSignature(context.activeOrganization.id, context.user.id)

  return <MySignatureClient image={saved?.image || null} updatedAt={saved?.updatedAt || null} copied={saved?.source === 'forge_1x'} company={context.activeOrganization.name} />
}

export default MySignature
