#!/usr/bin/env node
// Applies 2.0's migrations to 1.0's Aurora: the real command the CI rehearsal (scripts/portability/rehearse-aurora.cjs)
// stands in for. Runs as an ECS one-off task inside the VPC; see docs/DEPLOY_2X_PRODUCTION_PLAN.md.
//
//   node scripts/aurora/migrate-aurora.cjs [--dry-run] [--migrations <dir>]
//
// Connection (scripts/aurora/connection.cjs): FORGE_2X_DATABASE_URL, or FORGE_2X_DATABASE_SECRET_ARN (Secrets Manager,
// read through the AWS SDK), with FORGE_2X_DATABASE_HOST / _PORT / _NAME / _SSLMODE to fill in what the secret leaves
// out. In production the login is forge2_migrator. A login that is only a member of forge2_migrator (a local
// administrator) switches to it with set role, so every object is still created and owned by forge2_migrator.
//
// What it does:
//   - checks the platform shim (integration/aurora/00_platform_shim.sql) is in place and refuses to run without it.
//     An administrator applies the shim once, separately: forge2_migrator may not create schemas, roles or extensions;
//   - translates each migration in apps/web/supabase/migrations for Aurora, as the rehearsal does;
//   - skips every migration already in forge2.schema_migrations, so re-running it is safe;
//   - applies the rest in version order, one transaction per migration together with its ledger row, and stops at the
//     first failure (that migration rolls back; the ones before it stay applied);
//   - holds an advisory lock, so two runs never apply migrations at once.
// --dry-run lists what would run and changes nothing.
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { translateMigration, codeOnly } = require('../portability/sql.cjs')
const { resolveConnection, describe, runPsql, spawnPsql } = require('./connection.cjs')

const root = path.resolve(__dirname, '..', '..')
const MIGRATOR = 'forge2_migrator'
const LOCK_KEY = "hashtextextended('forge2:migrate-aurora', 0)"
const MARK = 'forge2-migrate:'

const parseArgs = argv => {
  const options = { dryRun: false, migrations: path.join(root, 'apps', 'web', 'supabase', 'migrations') }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]

    if (arg === '--dry-run') options.dryRun = true
    else if (arg === '--migrations') options.migrations = path.resolve(argv[++index])
    else if (arg === '--help' || arg === '-h') options.help = true
    else throw new Error(`Unknown option ${arg}.`)
  }

  return options
}

// Postgres refuses these inside a transaction block. None of 2.0's migrations use them today; if one ever does, it
// runs without the wrapping transaction and its ledger row is written right after it.
const NO_TRANSACTION = /\b(create|drop)\s+index\s+concurrently\b|\breindex\b[^;]*\bconcurrently\b|^\s*vacuum\b|\balter\s+system\b|\bcreate\s+database\b/im

const checksumOf = sql => crypto.createHash('sha256').update(sql).digest('hex')

/** Whether a ledger checksum is this migration's, with either line ending. */
const sameChecksum = (migration, checksum) => checksum === migration.checksum || checksum === migration.crlfChecksum

/** Every migration, translated for Aurora, in version order. */
const loadMigrations = dir => {
  const files = fs.readdirSync(dir).filter(file => /^\d{14}_.+\.sql$/.test(file)).sort()

  return files.map(file => {
    const [, version, name] = /^(\d{14})_(.+)\.sql$/.exec(file)
    // A Windows checkout (Git's core.autocrlf) has CRLF line endings. Checksums are taken over LF text, so an image
    // built on any machine records the same ones.
    const source = fs.readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n')
    const translated = translateMigration(source)

    return {
      file,
      version,
      name,
      sql: translated.sql,
      dropped: translated.dropped.length,
      // sha256 of the translated SQL.
      checksum: checksumOf(translated.sql),
      // What an image built from a CRLF checkout recorded before line endings were normalized. A ledger row with this
      // checksum is the same migration, not a changed one.
      crlfChecksum: checksumOf(translateMigration(source.replace(/\n/g, '\r\n')).sql),
      transaction: !NO_TRANSACTION.test(codeOnly(translated.sql))
    }
  })
}

const rows = (connection, sql) =>
  runPsql(connection, ['-At', '-F', '\t', '-v', 'ON_ERROR_STOP=1', '-c', sql])
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => line.split('\t'))

/** What the shim creates, read from the catalogs (any login can, before it is known to be the migrator). Returns the problems. */
const checkShim = connection => {
  const [[schemas, roles, ledger, extensions, users, uid]] = rows(
    connection,
    `select
       (select count(*) from pg_namespace where nspname in ('forge2', 'forge2_auth', 'forge2_ext')),
       (select count(*) from pg_roles where rolname in ('forge2_anon', 'forge2_authenticated', 'forge2_service', 'forge2_authenticator', 'forge2_migrator')),
       exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'forge2' and c.relname = 'schema_migrations'),
       (select count(*) from pg_extension e join pg_namespace n on n.oid = e.extnamespace where n.nspname = 'forge2_ext' and e.extname in ('pgcrypto', 'vector', 'btree_gist')),
       exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'forge2_auth' and c.relname = 'users'),
       exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'forge2_auth' and p.proname = 'uid')`
  )
  const problems = []

  if (Number(schemas) !== 3) problems.push('the forge2, forge2_auth and forge2_ext schemas')
  if (Number(roles) !== 5) problems.push('the five forge2_* roles')
  if (ledger !== 't') problems.push('the forge2.schema_migrations ledger')
  if (Number(extensions) !== 3) problems.push('pgcrypto, vector and btree_gist in forge2_ext')
  if (users !== 't' || uid !== 't') problems.push('the forge2_auth stand-in for Supabase Auth')

  return problems
}

/** Who we are and whether we may act as forge2_migrator. */
const checkRole = connection => {
  const [[user, member, owner]] = rows(
    connection,
    `select current_user, pg_has_role(current_user, '${MIGRATOR}', 'member'), pg_get_userbyid(nspowner) from pg_namespace where nspname = 'forge2'`
  )

  if (member !== 't') throw new Error(`Signed in as ${user}, which is not ${MIGRATOR} or a member of it. Use the ${MIGRATOR} login.`)
  if (owner !== MIGRATOR) throw new Error(`The forge2 schema is owned by ${owner}, not ${MIGRATOR}. Re-run the platform shim as an administrator.`)

  return user
}

/** The script that applies `pending`: one psql session, advisory lock, a transaction per migration. */
const buildScript = pending => {
  const session = [`set role ${MIGRATOR};`, 'set search_path = forge2, forge2_ext;']
  const lines = [
    '\\set ON_ERROR_STOP 1',
    ...session,
    `do $lock$ begin if not pg_try_advisory_lock(${LOCK_KEY}) then raise exception 'Another migrate-aurora run is applying migrations; try again when it finishes.'; end if; end $lock$;`
  ]

  for (const migration of pending) {
    const ledger = `insert into forge2.schema_migrations (version, name, checksum) values ('${migration.version}', '${migration.name.replace(/'/g, "''")}', '${migration.checksum}');`

    lines.push(`\\echo ${MARK} start ${migration.version}`)
    // Another run may have applied it between the plan and the lock: the ledger's primary key makes that fail here
    // rather than apply it twice.
    if (migration.transaction) lines.push('begin;', migration.sql, ';', ledger, 'commit;')
    else lines.push(migration.sql, ';', ledger)
    lines.push(`\\echo ${MARK} done ${migration.version}`)
    // A migration may change session settings (search_path, check_function_bodies); start the next one clean.
    lines.push('reset all;', ...session)
  }

  lines.push(`select pg_advisory_unlock(${LOCK_KEY});`)

  return lines.join('\n') + '\n'
}

const main = async () => {
  const options = parseArgs(process.argv.slice(2))

  if (options.help) {
    console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 21).map(line => line.replace(/^\/\/ ?/, '')).join('\n'))

    return
  }

  const connection = await resolveConnection('FORGE_2X_DATABASE')

  if (!connection) throw new Error('Set FORGE_2X_DATABASE_URL or FORGE_2X_DATABASE_SECRET_ARN.')

  console.log(`migrate-aurora: ${describe(connection)}${options.dryRun ? ' (dry run)' : ''}`)

  const shimProblems = checkShim(connection)

  if (shimProblems.length) {
    throw new Error(`The platform shim is not in place (missing ${shimProblems.join('; ')}). An administrator applies integration/aurora/00_platform_shim.sql once, then run this again.`)
  }

  const user = checkRole(connection)
  const migrations = loadMigrations(options.migrations)
  const applied = new Map(rows(connection, 'select version, checksum from forge2.schema_migrations order by version').map(([version, checksum]) => [version, checksum]))
  const known = new Set(migrations.map(migration => migration.version))
  const pending = migrations.filter(migration => !applied.has(migration.version))
  const changed = migrations.filter(migration => applied.has(migration.version) && !sameChecksum(migration, applied.get(migration.version)))
  const unknown = [...applied.keys()].filter(version => !known.has(version))
  const latest = [...applied.keys()].sort().pop()

  console.log(`  ${migrations.length} migrations in this build; ${applied.size} already applied; ${pending.length} to apply. Running as ${MIGRATOR}${user === MIGRATOR ? '' : ` (signed in as ${user})`}.`)

  for (const migration of changed) console.log(`  warning: ${migration.file} changed after it was applied (checksum differs). Applied migrations are never re-run; ship a new migration instead.`)
  if (unknown.length) console.log(`  warning: the ledger has ${unknown.length} migration(s) this build doesn't know (${unknown.slice(0, 5).join(', ')}${unknown.length > 5 ? ', …' : ''}): the database is ahead of this image.`)

  for (const migration of pending) {
    const notes = [
      migration.dropped ? `${migration.dropped} statement(s) dropped for Aurora` : '',
      migration.transaction ? '' : 'runs without a transaction',
      latest && migration.version < latest ? 'older than the latest applied' : ''
    ].filter(Boolean)

    console.log(`  ${options.dryRun ? 'would apply' : 'apply'} ${migration.file}${notes.length ? ` (${notes.join('; ')})` : ''}`)
  }

  if (!pending.length) {
    console.log('Nothing to apply: the database is up to date.')

    return
  }

  if (options.dryRun) {
    console.log(`Dry run: ${pending.length} migration(s) would be applied. Nothing was changed.`)

    return
  }

  const result = spawnPsql(connection, ['-q', '-f', '-'], { input: buildScript(pending) })
  const done = [...String(result.stdout || '').matchAll(new RegExp(`${MARK} done (\\d{14})`, 'g'))].map(match => match[1])
  const started = [...String(result.stdout || '').matchAll(new RegExp(`${MARK} start (\\d{14})`, 'g'))].map(match => match[1])

  if (result.status !== 0) {
    const failed = started.length > done.length ? pending.find(migration => migration.version === started[started.length - 1]) : null
    const message = String(result.stderr || '').trim().split('\n').slice(0, 12).join('\n')

    console.error(`Applied ${done.length} of ${pending.length} migration(s) before stopping.`)
    if (failed) console.error(`${failed.file} failed${failed.transaction ? ' and was rolled back' : ' (it ran without a transaction: check what it left behind)'}. Nothing after it ran.`)
    throw new Error(message || `psql exited with ${result.status}`)
  }

  console.log(`Applied ${done.length} migration(s). The database is up to date.`)
}

if (require.main === module) {
  main().catch(failure => {
    console.error('migrate-aurora failed: ' + failure.message)
    process.exit(1)
  })
}

module.exports = { loadMigrations, sameChecksum, buildScript, checkShim, NO_TRANSACTION }
