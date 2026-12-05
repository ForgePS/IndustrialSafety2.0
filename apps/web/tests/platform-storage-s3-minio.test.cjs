/**
 * The S3 storage driver against a real S3-compatible server (MinIO), through s3DriverFromEnv as the app builds it.
 * Skipped unless FORGE_S3_ENDPOINT is set. Creates its two buckets; every key it writes is under a fresh run id.
 *
 * MinIO is source-only now (no published images or binaries). Build its last release in Docker:
 *   FROM golang:1.24 AS build
 *   RUN git clone --depth 1 --branch RELEASE.2025-10-15T17-29-55Z https://github.com/minio/minio /src
 *   WORKDIR /src
 *   RUN CGO_ENABLED=0 go build -trimpath -o /minio .
 *   FROM debian:bookworm-slim
 *   COPY --from=build /minio /usr/bin/minio
 *   ENTRYPOINT ["minio"]
 * and start it with MINIO_ROOT_USER / MINIO_ROOT_PASSWORD and MINIO_KMS_SECRET_KEY=<name>:<base64 32 bytes>, mapping 9000.
 *
 * Run (MinIO on :9100 with a KMS key, so the default aws:kms encryption is exercised):
 *   FORGE_S3_ENDPOINT=http://127.0.0.1:9100 AWS_REGION=us-east-1 AWS_ACCESS_KEY_ID=… AWS_SECRET_ACCESS_KEY=… \
 *     node --experimental-strip-types --test apps/web/tests/platform-storage-s3-minio.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const crypto = require('crypto')

const { CreateBucketCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } = require('@aws-sdk/client-s3')

const endpoint = process.env.FORGE_S3_ENDPOINT
const skip = endpoint ? false : 'set FORGE_S3_ENDPOINT to run against MinIO'

const run = crypto.randomUUID()
const env = {
  AWS_REGION: process.env.AWS_REGION || 'us-east-1',
  FORGE_S3_ENDPOINT: endpoint,
  FORGE_S3_BUCKET: process.env.FORGE_S3_BUCKET || 'forge2-files',
  FORGE_1X_DOCUMENT_BUCKET: process.env.FORGE_1X_DOCUMENT_BUCKET || 'forge-1x-documents-local',
  FORGE_S3_KEY_PREFIX: 'forge2',
  FORGE_S3_SSE: process.env.FORGE_S3_SSE
}

let driver
let admin
const legacyKey = `tenants/t-${run}/incidents/i1/documents/ck${run.slice(0, 8)}-Incident report été.pdf`
const legacyBytes = Buffer.from(`%PDF-1.4 1.0 file ${run}`)

test.before(async () => {
  if (skip) return
  const { s3DriverFromEnv } = require(path.join(__dirname, '../src/lib/platform/storageS3.ts'))

  driver = s3DriverFromEnv(env)
  admin = new S3Client({ region: env.AWS_REGION, endpoint, forcePathStyle: true })

  for (const Bucket of [env.FORGE_S3_BUCKET, env.FORGE_1X_DOCUMENT_BUCKET]) {
    await admin.send(new CreateBucketCommand({ Bucket })).catch(error => {
      if (!['BucketAlreadyOwnedByYou', 'BucketAlreadyExists'].includes(error.name)) throw error
    })
  }

  // A file as 1.0 stores it: its own key, KMS-encrypted, in 1.0's bucket.
  await admin.send(new PutObjectCommand({ Bucket: env.FORGE_1X_DOCUMENT_BUCKET, Key: legacyKey, Body: legacyBytes, ContentType: 'application/pdf', ServerSideEncryption: 'aws:kms' }))
})

const evidencePath = `org-${run}/incident/i1/e1`

test('upload stores under <prefix><bucket>/<path>, encrypted, and never overwrites', { skip }, async () => {
  assert.deepEqual(await driver.upload('forge-evidence', evidencePath, new Uint8Array([1, 2, 3, 4]), 'image/png'), { error: null })

  const listed = await admin.send(new ListObjectsV2Command({ Bucket: env.FORGE_S3_BUCKET, Prefix: `forge2/forge-evidence/org-${run}/` }))

  assert.deepEqual(listed.Contents.map(object => object.Key), [`forge2/forge-evidence/${evidencePath}`])

  const head = await admin.send(new HeadObjectCommand({ Bucket: env.FORGE_S3_BUCKET, Key: `forge2/forge-evidence/${evidencePath}` }))

  assert.equal(head.ContentType, 'image/png')
  assert.equal(head.ContentLength, 4)
  assert.equal(head.ServerSideEncryption, env.FORGE_S3_SSE === 'none' ? undefined : env.FORGE_S3_SSE || 'aws:kms')

  assert.deepEqual(await driver.upload('forge-evidence', evidencePath, new Uint8Array([9]), 'image/png'), { error: { message: 'The file already exists.' } })
  assert.deepEqual((await driver.download('forge-evidence', evidencePath)).bytes, new Uint8Array([1, 2, 3, 4]), 'first upload kept')
})

test('ArrayBuffer and Blob bodies round-trip', { skip }, async () => {
  await driver.upload('forge-documents', `org-${run}/a.txt`, new TextEncoder().encode('array').buffer, 'text/plain')
  await driver.upload('forge-documents', `org-${run}/b.txt`, new Blob(['blob body']), 'text/plain')
  assert.equal(Buffer.from((await driver.download('forge-documents', `org-${run}/a.txt`)).bytes).toString(), 'array')
  assert.equal(Buffer.from((await driver.download('forge-documents', `org-${run}/b.txt`)).bytes).toString(), 'blob body')
})

test('signed URLs serve the file inline, or as an attachment under its name, and expire', { skip }, async () => {
  const inline = await driver.createSignedUrl('forge-evidence', evidencePath, 60)
  const res = await fetch(inline.url)

  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'image/png')
  assert.equal(res.headers.get('content-disposition'), null)
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), new Uint8Array([1, 2, 3, 4]))

  const named = await driver.createSignedUrl('forge-evidence', evidencePath, 60, { downloadAs: 'Site photo (north) été.png' })
  const attachment = await fetch(named.url)

  assert.equal(attachment.status, 200)
  assert.equal(attachment.headers.get('content-disposition'), `attachment; filename="Site photo (north) _t_.png"; filename*=UTF-8''Site%20photo%20%28north%29%20%C3%A9t%C3%A9.png`)

  const short = await driver.createSignedUrl('forge-evidence', evidencePath, 1)

  await new Promise(resolve => setTimeout(resolve, 2100))
  assert.equal((await fetch(short.url)).status, 403, 'expired link refused')
})

test('a missing file is not found', { skip }, async () => {
  assert.deepEqual(await driver.download('forge-evidence', `org-${run}/nope`), { bytes: null, error: { message: 'File not found.' } })
  assert.equal((await fetch((await driver.createSignedUrl('forge-evidence', `org-${run}/nope`, 60)).url)).status, 404)
})

test('remove deletes files, more than 1,000 at once, and a missing one is no error', { skip }, async () => {
  const paths = Array.from({ length: 1003 }, (_, i) => `org-${run}/bulk/${i}`)

  for (let i = 0; i < paths.length; i += 50) {
    await Promise.all(paths.slice(i, i + 50).map(p => driver.upload('forge-training', p, new Uint8Array([i % 256]), 'application/octet-stream')))
  }

  const count = async () => {
    let total = 0
    let ContinuationToken

    do {
      const page = await admin.send(new ListObjectsV2Command({ Bucket: env.FORGE_S3_BUCKET, Prefix: `forge2/forge-training/org-${run}/bulk/`, ContinuationToken }))

      total += page.KeyCount || 0
      ContinuationToken = page.NextContinuationToken
    } while (ContinuationToken)

    return total
  }

  assert.equal(await count(), 1003)
  assert.deepEqual(await driver.remove('forge-training', paths), { error: null })
  assert.equal(await count(), 0)

  assert.deepEqual(await driver.remove('forge-evidence', [evidencePath, `org-${run}/never-existed`]), { error: null })
  assert.equal((await driver.download('forge-evidence', evidencePath)).error.message, 'File not found.')
})

test("1.0's files are read from 1.0's bucket by their own keys", { skip }, async () => {
  assert.deepEqual(Buffer.from((await driver.download('forge-1x-documents', legacyKey)).bytes), legacyBytes)

  const { url, error } = await driver.createSignedUrl('forge-1x-documents', legacyKey, 60, { downloadAs: 'Incident report été.pdf' })

  assert.equal(error, null)
  assert.equal(new URL(url).pathname.startsWith(`/${env.FORGE_1X_DOCUMENT_BUCKET}/tenants/`), true, 'no 2.0 prefix')

  const res = await fetch(url)

  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'application/pdf')
  assert.match(res.headers.get('content-disposition'), /^attachment; filename="Incident report _t_.pdf"; filename\*=UTF-8''Incident%20report%20%C3%A9t%C3%A9.pdf$/)
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), legacyBytes)
})

test("1.0's files are never written or removed", { skip }, async () => {
  assert.match((await driver.upload('forge-1x-documents', legacyKey, new Uint8Array([0]), 'application/pdf')).error.message, /read-only/)
  assert.match((await driver.upload('forge-1x-documents', `tenants/t-${run}/new.pdf`, new Uint8Array([0]), 'application/pdf')).error.message, /read-only/)
  assert.match((await driver.remove('forge-1x-documents', [legacyKey])).error.message, /read-only/)

  const head = await admin.send(new HeadObjectCommand({ Bucket: env.FORGE_1X_DOCUMENT_BUCKET, Key: legacyKey }))

  assert.equal(head.ContentLength, legacyBytes.length, '1.0 file unchanged')
  const listed = await admin.send(new ListObjectsV2Command({ Bucket: env.FORGE_1X_DOCUMENT_BUCKET, Prefix: `tenants/t-${run}/` }))

  assert.deepEqual(listed.Contents.map(object => object.Key), [legacyKey], 'nothing new in 1.0 bucket')
})
