/**
 * Where the 1.0 copy puts photos 1.0 kept inside its records (data URLs in corrective actions and form answers): 2.0's
 * `forge-evidence` storage, at the paths the evidence rows record. Only apply writes; verify checks they are there.
 *
 *   --evidence-store / FORGE_2X_EVIDENCE_STORE
 *     s3://<bucket>/<key prefix>   2.0's S3 bucket (on Aurora). Objects go to <key prefix>forge-evidence/<path>, as
 *                                  2.0's S3 driver reads them (apps/web/src/lib/platform/storageS3.ts). When unset,
 *                                  FORGE_S3_BUCKET and FORGE_S3_KEY_PREFIX (2.0's own settings) give this.
 *     supabase                     2.0's Supabase Storage, through SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) and
 *                                  SUPABASE_SERVICE_ROLE_KEY.
 *     <folder>                     A local folder (<folder>/forge-evidence/<path>), for trials and tests.
 *
 * Paths are fixed by the 1.0 record and the photo's content, so running apply again writes the same objects.
 */
const path = require('path')

const files = require('../aurora/files.cjs')

const BUCKET = 'forge-evidence'

const fromEnv = (env = process.env) => {
  if (env.FORGE_2X_EVIDENCE_STORE) return env.FORGE_2X_EVIDENCE_STORE
  if (env.FORGE_S3_BUCKET) return `s3://${env.FORGE_S3_BUCKET}/${env.FORGE_S3_KEY_PREFIX || ''}`

  return null
}

const supabaseStore = env => {
  const url = String(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/+$/, '')
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY

  if (!url || !serviceKey) throw new Error('The supabase evidence store needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.')
  const object = key => `${url}/storage/v1/object/${BUCKET}/${key.split('/').map(encodeURIComponent).join('/')}`
  const headers = { authorization: `Bearer ${serviceKey}`, apikey: serviceKey }

  return {
    describe: `Supabase Storage ${url} (${BUCKET})`,
    async put(key, bytes, contentType) {
      const response = await fetch(object(key), { method: 'POST', headers: { ...headers, 'content-type': contentType, 'x-upsert': 'true' }, body: bytes })

      if (!response.ok) throw new Error(`Uploading ${key} to Supabase Storage failed: ${response.status} ${await response.text()}`)
    },
    async exists(key) {
      const response = await fetch(object(key).replace('/object/', '/object/authenticated/'), { method: 'HEAD', headers })

      return response.ok
    }
  }
}

/** The store named by `location` (or the environment), or null when none is set. */
const openEvidenceStore = (location, env = process.env) => {
  const where = location || fromEnv(env)

  if (!where) return null
  if (where === 'supabase') return supabaseStore(env)

  // On S3 the location is the bucket and 2.0's key prefix, joined to the bucket name as 2.0's driver joins them.
  const root = files.isS3(where) ? `${/^s3:\/\/[^/]+$/.test(where) ? `${where}/` : where}${BUCKET}` : path.join(where, BUCKET)
  const at = key => (files.isS3(root) ? `${root}/${key}` : path.join(root, ...key.split('/')))

  return {
    describe: `${root}/`,
    put: (key, bytes, contentType) => files.write(at(key), Buffer.from(bytes), contentType),
    exists: key => files.exists(at(key))
  }
}

module.exports = { openEvidenceStore, EVIDENCE_BUCKET: BUCKET }
