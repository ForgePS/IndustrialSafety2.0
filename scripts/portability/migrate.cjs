// Applies 2.0 to a database the way 1.0's Aurora gets it: the platform shim (as an administrator),
// then every translated migration as forge2_migrator, one transaction each, recorded in
// forge2.schema_migrations. Migrations already in the ledger are skipped, so a second run only
// applies what is new. Used by the CI rehearsal and the local off-Supabase stack.
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { query, runScript } = require('./db.cjs')
const { translateMigration } = require('./sql.cjs')

const root = path.resolve(__dirname, '..', '..')
const migrationsDir = path.join(root, 'apps', 'web', 'supabase', 'migrations')
const shimPath = path.join(root, 'integration', 'aurora', '00_platform_shim.sql')

const migrationFiles = () => fs.readdirSync(migrationsDir).filter(file => /^\d{14}_.+\.sql$/.test(file)).sort()

const firstLines = error => String(error.stderr || error.message).trim().split('\n').slice(0, 6).join('\n')

// The shim makes the admin a member of forge2_migrator. In production the migrate task signs in as
// forge2_migrator; here the admin switches to it with set role.
const applyShim = database => runScript(fs.readFileSync(shimPath, 'utf8'), { database })

const applyMigrations = (database, { log = () => {} } = {}) => {
  const files = migrationFiles()
  const applied = new Set(query('select version from forge2.schema_migrations', { database }).map(([version]) => version))
  let dropped = 0
  let count = 0

  for (const file of files) {
    const source = fs.readFileSync(path.join(migrationsDir, file), 'utf8')
    const translated = translateMigration(source)
    const [, version, name] = /^(\d{14})_(.+)\.sql$/.exec(file)

    dropped += translated.dropped.length

    if (applied.has(version)) continue

    const checksum = crypto.createHash('sha256').update(translated.sql).digest('hex')
    const script = [
      'set role forge2_migrator;',
      'set search_path = forge2, forge2_ext;',
      'begin;',
      translated.sql,
      ';',
      `insert into forge2.schema_migrations (version, name, checksum) values ('${version}', '${name}', '${checksum}');`,
      'commit;'
    ].join('\n')

    try {
      runScript(script, { database })
    } catch (error) {
      throw new Error(`${file}: ${firstLines(error)}`)
    }

    count += 1
    log(file)
  }

  return { files, applied: count, dropped }
}

module.exports = { applyShim, applyMigrations, migrationFiles, firstLines }
