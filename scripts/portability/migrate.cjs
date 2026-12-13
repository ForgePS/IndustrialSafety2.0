// Applies 2.0 to a database the way 1.0's Aurora gets it: the platform shim (as an administrator),
// then the translated migrations through scripts/aurora/migrate-aurora.cjs, the real command the
// production migrate task runs. Used by the CI rehearsal and the local off-Supabase stack, so both
// exercise that one code path. Migrations already in the ledger are skipped.
const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')
const { runScript } = require('./db.cjs')
const { loadMigrations } = require('../aurora/migrate-aurora.cjs')

const root = path.resolve(__dirname, '..', '..')
const migrationsDir = path.join(root, 'apps', 'web', 'supabase', 'migrations')
const shimPath = path.join(root, 'integration', 'aurora', '00_platform_shim.sql')
const migrateAurora = path.join(root, 'scripts', 'aurora', 'migrate-aurora.cjs')

const migrationFiles = () => fs.readdirSync(migrationsDir).filter(file => /^\d{14}_.+\.sql$/.test(file)).sort()

const firstLines = error => String(error.stderr || error.message).trim().split('\n').slice(0, 6).join('\n')

// The shim makes the admin a member of forge2_migrator. In production the migrate task signs in as
// forge2_migrator; here migrate-aurora signs in as the admin and switches to it with set role.
const applyShim = database => runScript(fs.readFileSync(shimPath, 'utf8'), { database })

// migrate-aurora's connection, matching db.cjs: SUPABASE_DB_URL when set (CI), otherwise psql inside
// the container (FORGE_DB_CONTAINER), reached over its own loopback.
const connectionEnv = database => {
  if (process.env.SUPABASE_DB_URL) {
    const url = new URL(process.env.SUPABASE_DB_URL)

    url.pathname = '/' + database

    return { FORGE_2X_DATABASE_URL: url.toString(), FORGE_PSQL_DOCKER: '' }
  }

  return {
    FORGE_2X_DATABASE_URL: `postgresql://postgres:postgres@127.0.0.1:5432/${database}`,
    FORGE_PSQL_DOCKER: process.env.FORGE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
  }
}

const applyMigrations = (database, { log = () => {} } = {}) => {
  const files = migrationFiles()
  const dropped = loadMigrations(migrationsDir).reduce((total, migration) => total + migration.dropped, 0)
  const env = { ...process.env, ...connectionEnv(database) }

  delete env.FORGE_2X_DATABASE_SECRET_ARN

  const result = spawnSync(process.execPath, [migrateAurora], { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const out = String(result.stdout || '')
  const appliedFiles = [...out.matchAll(/^\s+apply (\S+)/gm)].map(match => match[1])

  if (result.status !== 0) throw new Error(`migrate-aurora failed:\n${String(result.stderr || '').trim() || out.trim()}`)

  for (const file of appliedFiles) log(file)

  return { files, applied: appliedFiles.length, dropped }
}

module.exports = { applyShim, applyMigrations, migrationFiles, firstLines }
