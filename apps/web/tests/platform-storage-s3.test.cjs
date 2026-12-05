/**
 * Unit tests for the S3 storage driver (src/lib/platform/storageS3.ts), against a stubbed S3 client. No AWS needed.
 * Run: node --experimental-strip-types --test apps/web/tests/platform-storage-s3.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const { S3Client } = require('@aws-sdk/client-s3')
const { createS3Driver, s3DriverFromEnv, attachmentDisposition, LEGACY_DOCUMENTS_BUCKET } = require(path.join(__dirname, '../src/lib/platform/storageS3.ts'))

/** A stub S3 client: records every command and answers with `respond(command)`. */
const stubClient = (respond = () => ({})) => {
  const sent = []

  return {
    sent,
    send: async command => {
      sent.push({ name: command.constructor.name, input: command.input })

      return respond(command)
    }
  }
}

const setup = (options = {}) => {
  const client = stubClient(options.respond)
  const signed = []
  const driver = createS3Driver({
    bucket: 'forge2-files',
    legacyBucket: 'forge-1x-docs-prod',
    client,
    presign: async (command, expiresIn) => {
      signed.push({ name: command.constructor.name, input: command.input, expiresIn })

      return `https://signed.example/${command.input.Bucket}/${command.input.Key}`
    },
    ...options.config
  })

  return { driver, client, signed }
}

test('2.0 buckets are key prefixes in the one 2.0 bucket', async () => {
  const { driver, client } = setup()

  assert.deepEqual(await driver.upload('forge-evidence', 'org/incident/1/abc', new Uint8Array([1, 2, 3]), 'image/png'), { error: null })
  const put = client.sent[0]

  assert.equal(put.name, 'PutObjectCommand')
  assert.equal(put.input.Bucket, 'forge2-files')
  assert.equal(put.input.Key, 'forge-evidence/org/incident/1/abc')
  assert.equal(put.input.ContentType, 'image/png')
  assert.equal(put.input.ContentLength, 3)
  assert.equal(put.input.IfNoneMatch, '*', 'never overwrites, like upsert: false')
  assert.equal(put.input.ServerSideEncryption, 'aws:kms', 'encrypted like 1.0 writes')
})

test('the key prefix and encryption are configurable', async () => {
  const { driver, client } = setup({ config: { keyPrefix: 'forge2/', serverSideEncryption: 'none' } })

  await driver.upload('forge-documents', 'a/b.pdf', new ArrayBuffer(4), 'application/pdf')
  assert.equal(client.sent[0].input.Key, 'forge2/forge-documents/a/b.pdf')
  assert.equal('ServerSideEncryption' in client.sent[0].input, false)
})

test('upload takes ArrayBuffer, Uint8Array and Blob bodies', async () => {
  const { driver, client } = setup()

  await driver.upload('forge-support', 'x', new ArrayBuffer(2), 'text/plain')
  await driver.upload('forge-support', 'y', new Blob(['hello']), 'text/plain')
  assert.ok(client.sent.every(entry => entry.input.Body instanceof Uint8Array))
  assert.deepEqual(Array.from(client.sent[1].input.Body), Array.from(Buffer.from('hello')))
})

test('upload reports an existing file and other failures as errors', async () => {
  const exists = setup({ respond: () => Promise.reject(Object.assign(new Error('At least one precondition failed'), { name: 'PreconditionFailed' })) })

  assert.deepEqual(await exists.driver.upload('forge-evidence', 'x', new Uint8Array(1), 'text/plain'), { error: { message: 'The file already exists.' } })

  const denied = setup({ respond: () => Promise.reject(Object.assign(new Error('Access Denied'), { name: 'AccessDenied' })) })

  assert.deepEqual(await denied.driver.upload('forge-evidence', 'x', new Uint8Array(1), 'text/plain'), { error: { message: 'Access Denied' } })
})

test('remove deletes the prefixed keys in batches of 1,000', async () => {
  const { driver, client } = setup()

  assert.deepEqual(await driver.remove('forge-training', ['a', 'b']), { error: null })
  assert.equal(client.sent[0].name, 'DeleteObjectsCommand')
  assert.equal(client.sent[0].input.Bucket, 'forge2-files')
  assert.deepEqual(client.sent[0].input.Delete.Objects, [{ Key: 'forge-training/a' }, { Key: 'forge-training/b' }])

  const many = setup()

  await many.driver.remove('forge-evidence', Array.from({ length: 2001 }, (_, i) => `f${i}`))
  assert.deepEqual(many.client.sent.map(entry => entry.input.Delete.Objects.length), [1000, 1000, 1])

  const none = setup()

  assert.deepEqual(await none.driver.remove('forge-evidence', []), { error: null })
  assert.equal(none.client.sent.length, 0)
})

test('remove reports per-key failures', async () => {
  const { driver } = setup({ respond: () => ({ Errors: [{ Key: 'forge-evidence/a', Code: 'AccessDenied', Message: 'Access Denied' }] }) })

  assert.deepEqual(await driver.remove('forge-evidence', ['a']), { error: { message: 'Access Denied' } })
})

test('signed URLs sign a GetObject, inline or as an attachment', async () => {
  const { driver, signed } = setup()

  assert.deepEqual(await driver.createSignedUrl('forge-dot', 'org/q.pdf', 60), { url: 'https://signed.example/forge2-files/forge-dot/org/q.pdf', error: null })
  assert.equal(signed[0].name, 'GetObjectCommand')
  assert.equal(signed[0].expiresIn, 60)
  assert.equal('ResponseContentDisposition' in signed[0].input, false, 'inline by default')

  await driver.createSignedUrl('forge-evidence', 'org/e', 60, { downloadAs: 'Site photo.png' })
  assert.equal(signed[1].input.ResponseContentDisposition, `attachment; filename="Site photo.png"; filename*=UTF-8''Site%20photo.png`)
})

test('attachment names are safe in the header and exact in UTF-8', () => {
  assert.equal(attachmentDisposition('Rapport été.pdf'), `attachment; filename="Rapport _t_.pdf"; filename*=UTF-8''Rapport%20%C3%A9t%C3%A9.pdf`)
  assert.equal(attachmentDisposition('a"b\\c.txt'), `attachment; filename="c.txt"; filename*=UTF-8''c.txt`)
  assert.equal(attachmentDisposition('q"uote(1).txt'), `attachment; filename="q_uote(1).txt"; filename*=UTF-8''q%22uote%281%29.txt`)
  assert.match(attachmentDisposition(''), /filename="download"/)
})

test('download returns the bytes, and a missing file as not found', async () => {
  const { driver, client } = setup({ respond: () => ({ Body: { transformToByteArray: async () => new Uint8Array([9, 8]) } }) })

  assert.deepEqual(await driver.download('forge-wc-forms', 'org/form.pdf'), { bytes: new Uint8Array([9, 8]), error: null })
  assert.deepEqual(client.sent[0].input, { Bucket: 'forge2-files', Key: 'forge-wc-forms/org/form.pdf' })

  const missing = setup({ respond: () => Promise.reject(Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey' })) })

  assert.deepEqual(await missing.driver.download('forge-evidence', 'gone'), { bytes: null, error: { message: 'File not found.' } })
})

test("1.0's documents are read from 1.0's bucket by their own keys", async () => {
  const key = 'tenants/t1/incidents/i1/documents/ck123-report.pdf'
  const { driver, client, signed } = setup({ respond: () => ({ Body: { transformToByteArray: async () => new Uint8Array([1]) } }) })

  assert.equal(LEGACY_DOCUMENTS_BUCKET, 'forge-1x-documents')
  assert.deepEqual(await driver.createSignedUrl('forge-1x-documents', key, 60, { downloadAs: 'report.pdf' }), { url: `https://signed.example/forge-1x-docs-prod/${key}`, error: null })
  assert.equal(signed[0].input.Bucket, 'forge-1x-docs-prod')
  assert.equal(signed[0].input.Key, key, 'no prefix')
  assert.match(signed[0].input.ResponseContentDisposition, /^attachment; filename="report.pdf"/)

  assert.deepEqual((await driver.download('forge-1x-documents', key)).bytes, new Uint8Array([1]))
  assert.deepEqual(client.sent[0].input, { Bucket: 'forge-1x-docs-prod', Key: key })
})

test("1.0's documents are never written or removed", async () => {
  const { driver, client } = setup()

  assert.match((await driver.upload('forge-1x-documents', 'tenants/t1/x', new Uint8Array(1), 'text/plain')).error.message, /read-only/)
  assert.match((await driver.remove('forge-1x-documents', ['tenants/t1/x'])).error.message, /read-only/)
  assert.equal(client.sent.length, 0, 'nothing reached S3')
})

test("1.0's documents without FORGE_1X_DOCUMENT_BUCKET are unavailable, not misrouted", async () => {
  const { driver, client, signed } = setup({ config: { legacyBucket: undefined } })

  assert.match((await driver.createSignedUrl('forge-1x-documents', 'tenants/t1/x', 60)).error.message, /FORGE_1X_DOCUMENT_BUCKET/)
  assert.match((await driver.download('forge-1x-documents', 'tenants/t1/x')).error.message, /FORGE_1X_DOCUMENT_BUCKET/)
  assert.equal(client.sent.length + signed.length, 0)
})

test('an empty path is refused', async () => {
  const { driver, client } = setup()

  assert.ok((await driver.upload('forge-evidence', '', new Uint8Array(1), 'text/plain')).error)
  assert.ok((await driver.remove('forge-evidence', ['ok', ''])).error)
  assert.ok((await driver.createSignedUrl('forge-evidence', '', 60)).error)
  assert.equal(client.sent.length, 0)
})

test('the default presigner signs with the client: a real SigV4 URL carrying the disposition', async () => {
  const client = new S3Client({ region: 'us-east-1', credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret' } })
  const driver = createS3Driver({ bucket: 'forge2-files', legacyBucket: 'forge-1x-docs', client })
  const { url, error } = await driver.createSignedUrl('forge-1x-documents', 'tenants/t1/a b.pdf', 60, { downloadAs: 'a b.pdf' })

  assert.equal(error, null)
  const parsed = new URL(url)

  assert.equal(parsed.hostname, 'forge-1x-docs.s3.us-east-1.amazonaws.com')
  assert.equal(decodeURIComponent(parsed.pathname), '/tenants/t1/a b.pdf')
  assert.equal(parsed.searchParams.get('X-Amz-Expires'), '60')
  assert.equal(parsed.searchParams.get('response-content-disposition'), `attachment; filename="a b.pdf"; filename*=UTF-8''a%20b.pdf`)
  assert.ok(parsed.searchParams.get('X-Amz-Signature'))
})

test('the env driver needs a 2.0 bucket and a region, and checks the encryption setting', () => {
  assert.throws(() => s3DriverFromEnv({ AWS_REGION: 'us-east-1' }), /FORGE_S3_BUCKET/)
  assert.throws(() => s3DriverFromEnv({ FORGE_S3_BUCKET: 'b' }), /AWS_REGION/)
  assert.throws(() => s3DriverFromEnv({ FORGE_S3_BUCKET: 'b', AWS_REGION: 'us-east-1', FORGE_S3_SSE: 'kms' }), /FORGE_S3_SSE/)

  const driver = s3DriverFromEnv({ FORGE_S3_BUCKET: 'b', AWS_REGION: 'us-east-1', FORGE_S3_KEY_PREFIX: 'forge2', FORGE_S3_ENDPOINT: 'http://127.0.0.1:9000' })

  assert.equal(typeof driver.upload, 'function')
})

test('the env driver adds a slash to the key prefix and uses the endpoint path-style', async () => {
  process.env.AWS_ACCESS_KEY_ID = 'AKIDEXAMPLE'
  process.env.AWS_SECRET_ACCESS_KEY = 'secret'
  const driver = s3DriverFromEnv({ FORGE_S3_BUCKET: 'b', AWS_REGION: 'us-east-1', FORGE_S3_KEY_PREFIX: 'forge2', FORGE_S3_ENDPOINT: 'http://127.0.0.1:9000' })
  const { url } = await driver.createSignedUrl('forge-evidence', 'o/e', 30)

  assert.equal(new URL(url).origin, 'http://127.0.0.1:9000')
  assert.equal(new URL(url).pathname, '/b/forge2/forge-evidence/o/e')
})
