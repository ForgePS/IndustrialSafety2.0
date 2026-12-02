import { randomUUID } from 'node:crypto'

import { NextResponse } from 'next/server'

import { clamdConfig, clamdScan, hasEicar } from '@/lib/forgeImportScan'
import { conversationSession, MSG_BUCKET } from '@/lib/forgeMessagingAccess'
import { checkFile, MAX_FILE_BYTES } from '@/lib/forgeMessagingRules'
import { msgRpc, threadAccess } from '@/lib/forgeMessagingServer'
import { storage } from '@/lib/platform/storage'

export const dynamic = 'force-dynamic'

/**
 * Port slice 26: uploads one file for a conversation. Server actions are capped at 1 MB, so files go up here first and
 * the message that carries them claims them when it is sent. Membership and the company's attachment setting are
 * checked before the body is read. The type comes from the file's name and bytes, never from the browser.
 *
 * The malware check uses the Import Center's scanner: the anti-virus test signature always, and ClamAV when
 * FORGE_CLAMAV_HOST is set (if it can't be reached, the file is refused). The Import Center's workbook checks are for
 * spreadsheets being imported, so they aren't used on shared files.
 */

const fail = (error: string, status: number) => NextResponse.json({ error }, { status })

/** Room for the multipart form around the file. */
const LIMIT = MAX_FILE_BYTES + 64 * 1024
const TOO_BIG = 'Each file must be 25 MB or less.'
const TRY_AGAIN = 'Unable to upload the file. Try again.'

/** The body, or null once it goes over the limit: Content-Length can be missing or wrong. */
const readLimited = async (request: Request) => {
  const reader = request.body?.getReader()
  const chunks: Uint8Array[] = []
  let size = 0

  for (;;) {
    const { done, value } = reader ? await reader.read() : { done: true, value: undefined }

    if (done || !value) return new Uint8Array(Buffer.concat(chunks))
    size += value.byteLength

    if (size > LIMIT) {
      await reader?.cancel().catch(() => {})

      return null
    }

    chunks.push(value)
  }
}

const scanProblem = async (bytes: Uint8Array) => {
  const blocked = fail('This file was blocked by the security scan.', 400)

  if (hasEicar(bytes)) return blocked
  const scanner = clamdConfig()

  if (!scanner) return null
  const { verdict } = await clamdScan(bytes, scanner)

  if (verdict === 'failed') return fail('The file could not be scanned, so it was not uploaded. Try again.', 503)

  return verdict === 'clean' ? null : blocked
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const who = await conversationSession()
    const thread = who ? await threadAccess(who.organizationId, who.userId, (await params).id) : null

    if (!who || !thread) return fail('Not found.', 404)
    if (!thread.allow_attachments) return fail('Attachments are turned off for this company.', 403)
    if (Number(request.headers.get('content-length') || 0) > LIMIT) return fail(TOO_BIG, 413)
    const body = await readLimited(request)

    if (!body) return fail(TOO_BIG, 413)
    const form = await new Response(body, { headers: { 'Content-Type': request.headers.get('content-type') || '' } }).formData().catch(() => null)
    const file = form?.get('file')

    if (!file || typeof file === 'string') return fail('Choose a file to upload.', 400)
    const bytes = new Uint8Array(await file.arrayBuffer())
    const checked = checkFile(file.name, bytes)

    if ('error' in checked) return fail(checked.error, 400)
    const problem = await scanProblem(bytes)

    if (problem) return problem
    const path = `${who.organizationId}/${thread.thread_id}/${randomUUID()}`
    const upload = await storage().upload(MSG_BUCKET, path, bytes, checked.mime)

    if (upload.error) return fail(TRY_AGAIN, 500)

    const added = await msgRpc<string>('forge_msg_add_attachment', {
      p_organization_id: who.organizationId,
      p_actor_user_id: who.userId,
      p_thread_id: thread.thread_id,
      p_path: path,
      p_name: checked.name,
      p_mime: checked.mime,
      p_bytes: bytes.byteLength
    })

    if (!added.data) {
      const removed = await storage().remove(MSG_BUCKET, [path])

      if (removed.error) console.error('[messaging] an unused upload could not be deleted', path)

      // The person may have left, or attachments may have been turned off, during the upload.
      if (added.code === 'P0002') return fail('Not found.', 404)

      return added.code === '42501' ? fail(added.error || TRY_AGAIN, 403) : fail(TRY_AGAIN, 500)
    }

    return NextResponse.json({ id: added.data, name: checked.name, mime: checked.mime, size: bytes.byteLength })
  } catch (failure) {
    console.error('[messaging] upload', (failure as Error).message)

    return fail(TRY_AGAIN, 500)
  }
}
