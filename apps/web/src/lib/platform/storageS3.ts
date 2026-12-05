import { DeleteObjectsCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'

import type { StorageBucket, StorageDriver, StorageError } from './storage'

/**
 * The S3 driver: 2.0 on the same S3 storage as 1.0 (FORGE_STORAGE_PROVIDER=s3).
 *
 * 2.0's logical buckets are key prefixes in one 2.0 bucket: `forge-evidence` + `org/x/y` is the object
 * `<FORGE_S3_KEY_PREFIX>forge-evidence/org/x/y` in FORGE_S3_BUCKET.
 *
 * `forge-1x-documents` is 1.0's own document bucket (1.0's S3_DOCUMENT_BUCKET, FORGE_1X_DOCUMENT_BUCKET here). Its paths
 * are 1.0's object keys, used as they are. 2.0 only reads it and signs links to it; upload and remove are refused, so
 * 1.0's files are never changed.
 */
export const LEGACY_DOCUMENTS_BUCKET = 'forge-1x-documents' as const

/** DeleteObjects takes at most this many keys per request. */
const DELETE_BATCH = 1000

export type S3DriverConfig = {
  /** The 2.0 bucket holding every logical bucket as a key prefix. */
  bucket: string

  /** Prepended to every 2.0 key, e.g. `forge2/` when the 2.0 bucket is shared. Empty by default. */
  keyPrefix?: string

  /** 1.0's document bucket. Leave out and 1.0's files report as unavailable. */
  legacyBucket?: string

  /** Server-side encryption for 2.0 uploads. 1.0 writes with `aws:kms`; `none` sends no header (bucket default). */
  serverSideEncryption?: 'aws:kms' | 'AES256' | 'none'

  /** Anything with S3Client's `send`. Tests pass a stub. */
  client: Pick<S3Client, 'send'>

  /** Signs a GetObject. Defaults to the AWS presigner on `client`. */
  presign?: (command: GetObjectCommand, expiresInSeconds: number) => Promise<string>
}

const fail = (message: string): StorageError => ({ message })

const errorOf = (error: unknown, fallback: string): StorageError => {
  const name = (error as { name?: string } | null)?.name

  if (name === 'NoSuchKey' || name === 'NotFound') return fail('File not found.')

  return fail((error as { message?: string } | null)?.message || fallback)
}

/** `attachment` with an ASCII file name and the exact UTF-8 one (RFC 6266), so any browser saves it under that name. */
export const attachmentDisposition = (fileName: string) => {
  const base = fileName.replace(/\\/g, '/').split('/').pop() || 'download'
  const ascii = base.replace(/[^\x20-\x7e]+/g, '_').replace(/["\\]/g, '_').slice(0, 180) || 'download'
  const encoded = encodeURIComponent(base).replace(/['()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase())

  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`
}

const toBytes = async (body: ArrayBuffer | Uint8Array | Blob): Promise<Uint8Array> => {
  if (body instanceof Uint8Array) return body
  if (body instanceof ArrayBuffer) return new Uint8Array(body)

  return new Uint8Array(await body.arrayBuffer())
}

export const createS3Driver = (config: S3DriverConfig): StorageDriver => {
  const keyPrefix = config.keyPrefix || ''
  const sse = config.serverSideEncryption || 'aws:kms'
  const presign = config.presign || ((command, expiresIn) => getSignedUrl(config.client as S3Client, command, { expiresIn }))

  /** Where a logical bucket's path lives, or an error. */
  const locate = (bucket: StorageBucket, path: string): { Bucket: string; Key: string } | { error: StorageError } => {
    if (!path) return { error: fail('A file path is required.') }

    if (bucket === LEGACY_DOCUMENTS_BUCKET) {
      if (!config.legacyBucket) return { error: fail("1.0's file storage is not configured (FORGE_1X_DOCUMENT_BUCKET).") }

      return { Bucket: config.legacyBucket, Key: path }
    }

    return { Bucket: config.bucket, Key: `${keyPrefix}${bucket}/${path}` }
  }

  const readOnly = fail("Files in 1.0's file storage are read-only in 2.0.")

  return {
    async upload(bucket, path, body, contentType) {
      if (bucket === LEGACY_DOCUMENTS_BUCKET) return { error: readOnly }
      const where = locate(bucket, path)

      if ('error' in where) return { error: where.error }

      try {
        const bytes = await toBytes(body)

        await config.client.send(
          new PutObjectCommand({
            ...where,
            Body: bytes,
            ContentType: contentType,
            ContentLength: bytes.byteLength,
            // Never replace an existing file, like Supabase's upsert: false.
            IfNoneMatch: '*',
            ...(sse === 'none' ? {} : { ServerSideEncryption: sse })
          })
        )

        return { error: null }
      } catch (error) {
        if ((error as { name?: string })?.name === 'PreconditionFailed') return { error: fail('The file already exists.') }

        return { error: errorOf(error, 'Unable to upload the file.') }
      }
    },

    async remove(bucket, paths) {
      if (bucket === LEGACY_DOCUMENTS_BUCKET) return { error: readOnly }
      const keys: string[] = []

      for (const path of paths) {
        const where = locate(bucket, path)

        if ('error' in where) return { error: where.error }
        keys.push(where.Key)
      }

      try {
        for (let start = 0; start < keys.length; start += DELETE_BATCH) {
          const result = await config.client.send(
            new DeleteObjectsCommand({
              Bucket: config.bucket,
              Delete: { Objects: keys.slice(start, start + DELETE_BATCH).map(Key => ({ Key })), Quiet: true }
            })
          )
          const failed = result?.Errors?.[0]

          if (failed) return { error: fail(failed.Message || `Unable to remove ${failed.Key || 'a file'}.`) }
        }

        return { error: null }
      } catch (error) {
        return { error: errorOf(error, 'Unable to remove the file.') }
      }
    },

    async createSignedUrl(bucket, path, expiresInSeconds, options = {}) {
      const where = locate(bucket, path)

      if ('error' in where) return { url: null, error: where.error }

      try {
        const command = new GetObjectCommand({
          ...where,
          ...(options.downloadAs ? { ResponseContentDisposition: attachmentDisposition(options.downloadAs) } : {})
        })
        const url = await presign(command, expiresInSeconds)

        return url ? { url, error: null } : { url: null, error: fail('No signed URL returned.') }
      } catch (error) {
        return { url: null, error: errorOf(error, 'Unable to create a signed URL.') }
      }
    },

    async download(bucket, path) {
      const where = locate(bucket, path)

      if ('error' in where) return { bytes: null, error: where.error }

      try {
        const result = await config.client.send(new GetObjectCommand(where))

        if (!result?.Body) return { bytes: null, error: fail('File not found.') }

        return { bytes: await result.Body.transformToByteArray(), error: null }
      } catch (error) {
        return { bytes: null, error: errorOf(error, 'Unable to download the file.') }
      }
    }
  }
}

/** Builds the driver from the environment: AWS_REGION as in 1.0, FORGE_S3_* for 2.0's bucket, FORGE_1X_DOCUMENT_BUCKET for 1.0's. */
export const s3DriverFromEnv = (env: Record<string, string | undefined> = process.env): StorageDriver => {
  const bucket = env.FORGE_S3_BUCKET

  if (!bucket) throw new Error('FORGE_STORAGE_PROVIDER=s3 needs FORGE_S3_BUCKET.')
  if (!env.AWS_REGION) throw new Error('FORGE_STORAGE_PROVIDER=s3 needs AWS_REGION.')

  const sse = env.FORGE_S3_SSE || 'aws:kms'

  if (sse !== 'aws:kms' && sse !== 'AES256' && sse !== 'none') throw new Error(`Unknown FORGE_S3_SSE "${sse}" (aws:kms, AES256 or none).`)

  const keyPrefix = env.FORGE_S3_KEY_PREFIX || ''

  return createS3Driver({
    bucket,
    keyPrefix: keyPrefix && !keyPrefix.endsWith('/') ? `${keyPrefix}/` : keyPrefix,
    legacyBucket: env.FORGE_1X_DOCUMENT_BUCKET || undefined,
    serverSideEncryption: sse,
    client: new S3Client({
      region: env.AWS_REGION,
      // S3-compatible storage (MinIO) for local runs and the Aurora rehearsal.
      ...(env.FORGE_S3_ENDPOINT ? { endpoint: env.FORGE_S3_ENDPOINT, forcePathStyle: true } : {})
    })
  })
}
