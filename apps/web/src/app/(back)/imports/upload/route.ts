import { NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { routeFail as fail, sameOrigin } from '@/lib/forgeDocumentRoute'
import { safeFileName } from '@/lib/forgeDocumentRules'
import { importSession, runProblem } from '@/lib/forgeImportAccess'
import type { ImportType } from '@/lib/forgeImportRules'
import { IMPORT_TYPES } from '@/lib/forgeImportRules'
import { IMPORT_MAX_BYTES, loadImportProfile, startImport } from '@/lib/forgeImportServer'

/**
 * Port slice 23: upload a CSV for import (multipart: file, type, profileId). Up to 10 MB of UTF-8 text; the headers
 * are read, the row count checked against the company's largest file, and the file kept privately in 'forge-imports'
 * at <org>/<uuid>.csv with its sha256. Returns the new job's id.
 */
export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail('Invalid request origin.', 403)
  if (Number(request.headers.get('content-length') || 0) > IMPORT_MAX_BYTES + 200_000) return fail('Files must be 10 MB or smaller.', 413)

  const who = await importSession()

  if (!who) return fail('Not found.', 404)
  const form = await request.formData().catch(() => null)
  const file = form?.get('file')
  const type = String(form?.get('type') || '')
  const profileId = String(form?.get('profileId') || '') || null

  if (!(IMPORT_TYPES as readonly string[]).includes(type)) return fail('Choose what to import.', 400)
  const problem = runProblem(who.rights, type as ImportType)

  if (problem) return fail(problem, 403)
  if (!(file instanceof File) || file.size < 1) return fail('Choose the CSV file.', 400)
  if (file.size > IMPORT_MAX_BYTES) return fail('Files must be 10 MB or smaller.', 400)

  const bytes = new Uint8Array(await file.arrayBuffer())

  // A spreadsheet saved as .xlsx, or any binary file, is refused: CSV is text.
  if (bytes.slice(0, 4096).some(byte => byte === 0) || (bytes[0] === 0x50 && bytes[1] === 0x4b)) return fail('Save the spreadsheet as CSV (comma separated) and upload that.', 400)

  const profile = profileId ? await loadImportProfile(who.organizationId, profileId) : null

  if (profileId && (!profile || profile.import_type !== type)) return fail("That saved mapping wasn't found for this import.", 400)

  const started = await startImport({ organizationId: who.organizationId, userId: who.userId, type: type as ImportType, fileName: safeFileName(file.name), bytes, profileId: profile?.id || null })

  if (started.error) return fail(started.error, 400)
  await writeForgeAudit({
    actorUserId: who.userId,
    organizationId: who.organizationId,
    action: 'import.uploaded',
    entityType: 'import_job',
    entityId: started.id as string,
    afterValue: { import_type: type, file_name: safeFileName(file.name), size_bytes: file.size }
  }).catch(() => {})
  revalidatePath('/imports')

  return NextResponse.json({ id: started.id })
}
