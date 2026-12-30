import { createServiceRoleClient } from '@repo/supabase/server'

import { LEGACY_DOCUMENTS_BUCKET, s3DriverFromEnv } from './storageS3'

/**
 * File storage for 2.0 server code. Every upload, download, signed link and delete goes through here,
 * so moving into 1.0's AWS swaps this driver for S3 (storageS3.ts) without touching modules
 * (docs/INTEGRATION_2X_INTO_1X_PLAN.md). Callers authorize access before calling; the driver does not.
 *
 * Buckets are logical names. On Supabase they are Storage buckets; on S3 they become key prefixes.
 *
 * `forge-1x-documents` is 1.0's own document storage, which 2.0 keeps: files copied from 1.0 are read where 1.0 stored
 * them (paths are 1.0's object keys) and are never written or removed by 2.0. Only the S3 driver (storageS3.ts) reaches it.
 */
export type StorageBucket =
  | 'forge-1x-documents'
  | 'forge-branding'
  | 'forge-chemical-sds'
  | 'forge-contractors'
  | 'forge-documents'
  | 'forge-dot'
  | 'forge-evidence'
  | 'forge-fleet'
  | 'forge-hr'
  | 'forge-loto'
  | 'forge-manufacturing'
  | 'forge-messaging'
  | 'forge-sanitation'
  | 'forge-support'
  | 'forge-training'
  | 'forge-warehouse'
  | 'forge-wc-forms'

export type StorageError = { message: string }

export type SignedUrlOptions = {

  /** Serve as a download with this file name. Leave out to let the browser show the file inline. */
  downloadAs?: string
}

export interface StorageDriver {
  upload(bucket: StorageBucket, path: string, body: ArrayBuffer | Uint8Array | Blob, contentType: string): Promise<{ error: StorageError | null }>
  remove(bucket: StorageBucket, paths: string[]): Promise<{ error: StorageError | null }>
  createSignedUrl(bucket: StorageBucket, path: string, expiresInSeconds: number, options?: SignedUrlOptions): Promise<{ url: string | null; error: StorageError | null }>
  download(bucket: StorageBucket, path: string): Promise<{ bytes: Uint8Array | null; error: StorageError | null }>
}

const asError = (error: { message?: string } | null | undefined): StorageError | null => (error ? { message: error.message || 'Storage request failed.' } : null)

export { LEGACY_DOCUMENTS_BUCKET }

const legacyUnavailable = { message: "This file is in 1.0's file storage, which 2.0 can only read with the S3 storage driver." }

const supabaseDriver: StorageDriver = {
  async upload(bucket, path, body, contentType) {
    if (bucket === LEGACY_DOCUMENTS_BUCKET) return { error: legacyUnavailable }
    const { error } = await (createServiceRoleClient() as any).storage.from(bucket).upload(path, body, { contentType, upsert: false })

    return { error: asError(error) }
  },

  async remove(bucket, paths) {
    if (bucket === LEGACY_DOCUMENTS_BUCKET) return { error: legacyUnavailable }
    const { error } = await (createServiceRoleClient() as any).storage.from(bucket).remove(paths)

    return { error: asError(error) }
  },

  async createSignedUrl(bucket, path, expiresInSeconds, options = {}) {
    if (bucket === LEGACY_DOCUMENTS_BUCKET) return { url: null, error: legacyUnavailable }

    const { data, error } = await (createServiceRoleClient() as any).storage
      .from(bucket)
      .createSignedUrl(path, expiresInSeconds, options.downloadAs ? { download: options.downloadAs } : undefined)

    return { url: data?.signedUrl ?? null, error: asError(error) || (data?.signedUrl ? null : { message: 'No signed URL returned.' }) }
  },

  async download(bucket, path) {
    if (bucket === LEGACY_DOCUMENTS_BUCKET) return { bytes: null, error: legacyUnavailable }
    const { data, error } = await (createServiceRoleClient() as any).storage.from(bucket).download(path)

    if (error || !data) return { bytes: null, error: asError(error) || { message: 'File not found.' } }

    return { bytes: new Uint8Array(await data.arrayBuffer()), error: null }
  }
}

let s3Driver: StorageDriver | null = null

const drivers: Record<string, () => StorageDriver> = {
  supabase: () => supabaseDriver,

  // Built on first use from AWS_REGION and FORGE_S3_* (storageS3.ts), then reused.
  s3: () => (s3Driver ??= s3DriverFromEnv())
}

/** The configured driver. FORGE_STORAGE_PROVIDER selects it: `supabase` (default) or `s3` (1.0's AWS). */
export const storage = (): StorageDriver => {
  const name = process.env.FORGE_STORAGE_PROVIDER || 'supabase'
  const driver = drivers[name]

  if (!driver) throw new Error(`Unknown FORGE_STORAGE_PROVIDER "${name}".`)

  return driver()
}
