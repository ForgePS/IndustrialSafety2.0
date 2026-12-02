import { NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { routeFail as fail, sameOrigin } from '@/lib/forgeDocumentRoute'
import { safeFileName } from '@/lib/forgeDocumentRules'
import { importSession, runProblem } from '@/lib/forgeImportAccess'
import type { ImportType } from '@/lib/forgeImportRules'
import { IMPORT_TYPES } from '@/lib/forgeImportRules'
import { IMPORT_MAX_BYTES, loadImportProfile, startImport } from '@/lib/forgeImportServer'
import { detectImportFormat } from '@/lib/forgeImportScan'
import { FORM_OVERHEAD_BYTES, readFormCapped } from '@/lib/forgeUploadBody'

/**
 * Port slice 23: upload a file for import (multipart: file, type, profileId, sheet). Slice 23c: a CSV (UTF-8 text) or an
 * Excel workbook (.xlsx; `sheet` picks the sheet, else the first visible one), up to 10 MB. Every file is scanned for
 * malware before it is stored (startImport): an infected or suspicious file is not stored and its job is created
 * quarantined, as evidence; a scan that couldn't finish waits for a manager's review. Returns the new job's id (and
 * `quarantined` when it was).
 */
export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail('Invalid request origin.', 403)
  if (Number(request.headers.get('content-length') || 0) > IMPORT_MAX_BYTES + 200_000) return fail('Files must be 10 MB or smaller.', 413)

  const who = await importSession()

  if (!who) return fail('Not found.', 404)
  const read = await readFormCapped(request, IMPORT_MAX_BYTES + FORM_OVERHEAD_BYTES)

  if ('tooBig' in read) return fail('Files must be 10 MB or smaller.', 413)
  const form = 'form' in read ? read.form : null
  const file = form?.get('file')
  const type = String(form?.get('type') || '')
  const profileId = String(form?.get('profileId') || '') || null
  const sheet = String(form?.get('sheet') || '').trim().slice(0, 120) || null

  if (!(IMPORT_TYPES as readonly string[]).includes(type)) return fail('Choose what to import.', 400)
  const problem = runProblem(who.rights, type as ImportType)

  if (problem) return fail(problem, 403)
  if (!(file instanceof File) || file.size < 1) return fail('Choose the CSV or Excel file.', 400)
  if (file.size > IMPORT_MAX_BYTES) return fail('Files must be 10 MB or smaller.', 400)

  const bytes = new Uint8Array(await file.arrayBuffer())
  const fileName = safeFileName(file.name)
  const detected = detectImportFormat(bytes, fileName)

  if ('problem' in detected) return fail(detected.problem, 400)

  const profile = profileId ? await loadImportProfile(who.organizationId, profileId) : null

  if (profileId && (!profile || profile.import_type !== type)) return fail("That saved mapping wasn't found for this import.", 400)

  const started = await startImport({ organizationId: who.organizationId, userId: who.userId, type: type as ImportType, fileName, bytes, profileId: profile?.id || null, sheet })

  if (started.error) return fail(started.error, 400)
  await writeForgeAudit({
    actorUserId: who.userId,
    organizationId: who.organizationId,
    action: started.quarantined ? 'import.quarantined' : 'import.uploaded',
    entityType: 'import_job',
    entityId: started.id as string,
    afterValue: {
      import_type: type,
      file_name: fileName,
      size_bytes: file.size,
      file_format: started.format,
      sheet_name: started.sheetName || null,
      scan_verdict: started.scan?.verdict,
      scan_engine: started.scan?.engine,
      scan_detail: started.scan?.detail || null
    },
    reason: started.quarantined ? `Malware scan: ${started.scan?.detail || started.scan?.verdict}` : undefined
  }).catch(() => {})
  revalidatePath('/imports')

  return NextResponse.json({ id: started.id, quarantined: Boolean(started.quarantined) })
}
