/**
 * Reads a multipart upload with a byte cap enforced while the body streams in. request.formData() buffers the whole
 * body first, and Content-Length can be missing (a chunked upload) or wrong, so checking the file's size afterwards
 * doesn't stop a huge request filling memory. No "@/" imports, so the unit tests can load it.
 */

/** Room for the multipart form around the file. */
export const FORM_OVERHEAD_BYTES = 64 * 1024

export type CappedForm = { form: FormData } | { tooBig: true } | { invalid: true }

/** The body's bytes, or null once it goes over maxBytes (the rest isn't read). */
export const readBodyCapped = async (request: Request, maxBytes: number): Promise<Uint8Array | null> => {
  if (Number(request.headers.get('content-length') || 0) > maxBytes) return null
  const reader = request.body?.getReader()

  if (!reader) return new Uint8Array(0)
  const chunks: Uint8Array[] = []
  let size = 0

  for (;;) {
    const { done, value } = await reader.read()

    if (done || !value) break
    size += value.byteLength

    if (size > maxBytes) {
      await reader.cancel().catch(() => {})

      return null
    }

    chunks.push(value)
  }

  const body = new Uint8Array(size)
  let offset = 0

  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }

  return body
}

/** The parsed form, tooBig when the body is over maxBytes, or invalid when it isn't a readable multipart form. */
export const readFormCapped = async (request: Request, maxBytes: number): Promise<CappedForm> => {
  const body = await readBodyCapped(request, maxBytes)

  if (!body) return { tooBig: true }

  const form = await new Response(body, { headers: { 'Content-Type': request.headers.get('content-type') || '' } }).formData().catch(() => null)

  return form ? { form } : { invalid: true }
}
