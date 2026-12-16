import { NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { companyLogoPathFor } from '@/lib/forgeCompanyLogo'
import {
  COMPANY_LOGO_BUCKET,
  COMPANY_LOGO_MAX_BYTES,
  COMPANY_LOGO_SIZE_MESSAGE,
  COMPANY_LOGO_TYPE_MESSAGE,
  companyLogoPath,
  sniffCompanyLogo
} from '@/lib/forgeCompanyLogoRules'
import { routeFail, sameOrigin } from '@/lib/forgeDocumentRoute'
import { tenantPermissionOrNull } from '@/lib/forgeLotoServer'
import { FORM_OVERHEAD_BYTES, readFormCapped } from '@/lib/forgeUploadBody'
import { storage } from '@/lib/platform/storage'

/**
 * The company logo printed on records (Company Settings). POST multipart `file` (PNG or JPEG up to 1 MB, checked by
 * its first bytes) sets or replaces it; DELETE removes it. Needs tenant.settings.manage. Stored privately in
 * 'forge-branding' at <org>/logo-<id>.<ext>; the replaced file is deleted after the new path is saved.
 */

const finish = async (organizationId: string, userId: string, action: string, before: string | null, after: string | null) => {
  await writeForgeAudit({
    actorUserId: userId,
    organizationId,
    action,
    entityType: 'organization',
    entityId: organizationId,
    beforeValue: { logo_path: before },
    afterValue: { logo_path: after }
  }).catch(() => {})

  if (before && before !== after) await storage().remove(COMPANY_LOGO_BUCKET, [before])
  revalidatePath('/company/settings')
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return routeFail('Invalid request origin.', 403)
  if (Number(request.headers.get('content-length') || 0) > COMPANY_LOGO_MAX_BYTES + FORM_OVERHEAD_BYTES) return routeFail(COMPANY_LOGO_SIZE_MESSAGE, 413)

  const context = await tenantPermissionOrNull('tenant.settings.manage')

  if (!context) return routeFail('Not found.', 404)

  const read = await readFormCapped(request, COMPANY_LOGO_MAX_BYTES + FORM_OVERHEAD_BYTES)

  if ('tooBig' in read) return routeFail(COMPANY_LOGO_SIZE_MESSAGE, 413)
  const file = 'form' in read ? read.form.get('file') : null

  if (!(file instanceof File) || file.size < 1) return routeFail('Choose an image for the logo.', 400)
  if (file.size > COMPANY_LOGO_MAX_BYTES) return routeFail(COMPANY_LOGO_SIZE_MESSAGE, 400)

  const bytes = new Uint8Array(await file.arrayBuffer())
  const type = sniffCompanyLogo(bytes)

  if (!type) return routeFail(COMPANY_LOGO_TYPE_MESSAGE, 400)

  const organizationId = context.activeOrganization.id as string
  const before = await companyLogoPathFor(organizationId)
  const path = companyLogoPath(organizationId, crypto.randomUUID(), type)
  const { error: uploadError } = await storage().upload(COMPANY_LOGO_BUCKET, path, bytes, type)

  if (uploadError) return routeFail('Unable to upload the logo.', 500)

  const { error } = await (createServiceRoleClient() as any).from('organizations').update({ logo_path: path }).eq('id', organizationId)

  if (error) {
    await storage().remove(COMPANY_LOGO_BUCKET, [path])

    return routeFail('Unable to save the logo.', 500)
  }

  await finish(organizationId, context.user.id, 'company.logo_set', before, path)

  return NextResponse.json({ ok: true })
}

export async function DELETE(request: Request) {
  if (!sameOrigin(request)) return routeFail('Invalid request origin.', 403)

  const context = await tenantPermissionOrNull('tenant.settings.manage')

  if (!context) return routeFail('Not found.', 404)

  const organizationId = context.activeOrganization.id as string
  const before = await companyLogoPathFor(organizationId)

  if (!before) return NextResponse.json({ ok: true })

  const { error } = await (createServiceRoleClient() as any).from('organizations').update({ logo_path: null }).eq('id', organizationId)

  if (error) return routeFail('Unable to remove the logo.', 500)

  await finish(organizationId, context.user.id, 'company.logo_removed', before, null)

  return NextResponse.json({ ok: true })
}
