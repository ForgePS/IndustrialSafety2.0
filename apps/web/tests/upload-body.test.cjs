const test = require('node:test')
const assert = require('node:assert/strict')

const { readBodyCapped, readFormCapped } = require('../src/lib/forgeUploadBody.ts')

/** A streamed (chunked) request with no Content-Length, counting how many chunks were pulled. */
const chunked = (chunkCount, chunkBytes, headers = {}) => {
  const pulled = { count: 0 }
  const body = new ReadableStream({
    pull(controller) {
      if (pulled.count >= chunkCount) return controller.close()
      pulled.count += 1
      controller.enqueue(new Uint8Array(chunkBytes).fill(97))
    }
  })

  return { request: new Request('http://localhost/upload', { method: 'POST', body, headers, duplex: 'half' }), pulled }
}

const multipart = async (bytes, extra = {}) => {
  const form = new FormData()

  form.append('file', new File([bytes], 'a.csv', { type: 'text/csv' }))
  for (const [key, value] of Object.entries(extra)) form.append(key, value)
  const probe = new Request('http://localhost/upload', { method: 'POST', body: form })

  return { body: new Uint8Array(await probe.arrayBuffer()), type: probe.headers.get('content-type') }
}

test('a chunked body with no Content-Length stops at the cap without reading the rest', async () => {
  const { request, pulled } = chunked(1000, 64 * 1024)

  assert.equal(request.headers.get('content-length'), null)
  assert.equal(await readBodyCapped(request, 1024 * 1024), null)
  assert.ok(pulled.count <= 20, `read ${pulled.count} chunks of 1000`)
})

test('a body at or under the cap is returned whole', async () => {
  const { request } = chunked(4, 1000)
  const body = await readBodyCapped(request, 4000)

  assert.equal(body.byteLength, 4000)
})

test('a Content-Length over the cap is refused before reading', async () => {
  // Request drops a hand-set Content-Length, so this uses a request-shaped object.
  let read = false
  const request = { headers: new Headers({ 'content-length': '999999' }), body: { getReader: () => ((read = true), null) } }

  assert.equal(await readBodyCapped(request, 1000), null)
  assert.equal(read, false)
})

test('readFormCapped parses a form under the cap and refuses one over it', async () => {
  const { body, type } = await multipart(new Uint8Array(5000).fill(65), { type: 'assets' })
  const ok = await readFormCapped(new Request('http://localhost/u', { method: 'POST', body, headers: { 'content-type': type } }), 10_000)

  assert.ok('form' in ok)
  assert.equal(ok.form.get('type'), 'assets')
  assert.equal((await ok.form.get('file').arrayBuffer()).byteLength, 5000)

  const over = await readFormCapped(new Request('http://localhost/u', { method: 'POST', body, headers: { 'content-type': type } }), 1000)

  assert.deepEqual(over, { tooBig: true })
})

test('a body that is not multipart is invalid, not an error', async () => {
  const result = await readFormCapped(new Request('http://localhost/u', { method: 'POST', body: 'hello', headers: { 'content-type': 'text/plain' } }), 1000)

  assert.deepEqual(result, { invalid: true })
})
