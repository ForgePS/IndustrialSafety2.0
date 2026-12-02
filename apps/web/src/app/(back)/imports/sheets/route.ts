import { NextResponse } from 'next/server'

import { routeFail as fail, sameOrigin } from '@/lib/forgeDocumentRoute'
import { importSession } from '@/lib/forgeImportAccess'
import { IMPORT_MAX_BYTES } from '@/lib/forgeImportServer'
import { FORM_OVERHEAD_BYTES, readFormCapped } from '@/lib/forgeUploadBody'
import { detectImportFormat } from '@/lib/forgeImportScan'
import { readXlsx, XlsxError } from '@/lib/forgeXlsx'

/**
 * Port slice 23e: the sheets of an Excel workbook, so the upload form can offer them before the file is uploaded
 * (multipart: file). Nothing is stored; the upload itself still scans and reads the file. Returns
 * `{ sheets: [{ name, hidden }], first }` where `first` is the sheet read when none is picked.
 */
export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail('Invalid request origin.', 403)
  if (Number(request.headers.get('content-length') || 0) > IMPORT_MAX_BYTES + 200_000) return fail('Files must be 10 MB or smaller.', 413)

  const who = await importSession()

  if (!who || !who.rights.run) return fail('Not found.', 404)
  const read = await readFormCapped(request, IMPORT_MAX_BYTES + FORM_OVERHEAD_BYTES)

  if ('tooBig' in read) return fail('Files must be 10 MB or smaller.', 413)
  const form = 'form' in read ? read.form : null
  const file = form?.get('file')

  if (!(file instanceof File) || file.size < 1) return fail('Choose the Excel file.', 400)
  if (file.size > IMPORT_MAX_BYTES) return fail('Files must be 10 MB or smaller.', 400)
  const bytes = new Uint8Array(await file.arrayBuffer())
  const detected = detectImportFormat(bytes, file.name)

  if ('problem' in detected) return fail(detected.problem, 400)
  if (detected.format !== 'xlsx') return fail('Only an Excel workbook has sheets.', 400)

  try {
    const workbook = readXlsx(bytes, { maxRows: 1 })

    return NextResponse.json({ sheets: workbook.sheets.map(sheet => ({ name: sheet.name, hidden: sheet.hidden })), first: workbook.sheetName })
  } catch (failure) {
    return fail(failure instanceof XlsxError ? failure.message : 'The workbook could not be read.', 400)
  }
}
