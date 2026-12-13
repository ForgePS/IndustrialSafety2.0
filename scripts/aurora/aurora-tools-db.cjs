#!/usr/bin/env node
/**
 * End-to-end check of the tools that set up and fill 2.0's database on 1.0's Aurora, against a plain Postgres 15 with
 * pgvector (no Supabase roles or schemas: the closest local stand-in for Aurora). Like production, 1.0 and 2.0 share
 * one database: 1.0's tables in public, 2.0's in forge2 and forge2_auth.
 *
 *   docker run -d --name forge2-aurora-tools -e POSTGRES_PASSWORD=postgres pgvector/pgvector:pg15
 *   node --experimental-strip-types scripts/aurora/aurora-tools-db.cjs [--keep]
 *
 * FORGE_AURORA_TEST_CONTAINER names the container (default forge2-aurora-tools); psql runs inside it.
 * --keep leaves the database (forge_aurora_tools) in place for inspection.
 *
 * 1. Builds 1.0's schema (every 1.0 migration), then checks migrate-aurora refuses to run without the platform shim.
 * 2. Applies the shim as the administrator, as ops does once per database.
 * 3. migrate-aurora as the forge2_migrator login: --dry-run changes nothing; a run applies every migration; a second
 *    run (connection read from a Secrets Manager secret, through a stub of the AWS SDK) applies none. A login that
 *    isn't forge2_migrator is refused, and a failing migration stops the run and rolls back alone.
 * 4. The 1.0 → 2.0 copy (scripts/legacy-migration/legacy-migration-db.cjs) in the aurora layout: reading 1.0 through
 *    a read-only login and writing 2.0 as forge2_migrator, the way the ECS task will.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const assert = require('node:assert/strict')
const { execFileSync, spawnSync } = require('child_process')

const CONTAINER = process.env.FORGE_AURORA_TEST_CONTAINER || 'forge2-aurora-tools'
const DB = 'forge_aurora_tools'
const root = path.resolve(__dirname, '..', '..')
const keep = process.argv.includes('--keep')
const MIGRATE = path.join(__dirname, 'migrate-aurora.cjs')
const MIGRATOR_PASSWORD = 'local-migrator-only'
const READER_PASSWORD = 'local-reader-only'

// URLs as seen from inside the container, where psql runs.
const url = (user, password, database = DB) => `postgresql://${user}:${password}@localhost:5432/${database}`
const ADMIN_URL = url('postgres', 'postgres')
const MIGRATOR_URL = url('forge2_migrator', MIGRATOR_PASSWORD)
const READER_URL = url('forge1x_reader', READER_PASSWORD)

const admin = (sql, database = DB) =>
  execFileSync('docker', ['exec', '-i', CONTAINER, 'psql', '-X', '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1', '-q', '-At', '-F', '|'], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()

const toolEnv = extra => ({ ...process.env, FORGE_PSQL_DOCKER: CONTAINER, FORGE_2X_DATABASE_URL: '', FORGE_2X_DATABASE_SECRET_ARN: '', SUPABASE_DB_URL: '', ...extra })

const run = (script, args, env, { fail = false } = {}) => {
  const result = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', script, ...args], { env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  const output = String(result.stdout) + String(result.stderr)

  if (fail ? result.status === 0 : result.status !== 0) assert.fail(`${path.basename(script)} ${args.join(' ')} ${fail ? 'should have failed' : `failed (${result.status})`}:\n${output}`)

  return output
}

const migrate = (args, env, options) => run(MIGRATE, args, toolEnv(env), options)

// A stand-in for @aws-sdk/client-secrets-manager that serves one secret in RDS's JSON shape, so the secret path runs
// exactly as in ECS up to the network call.
const stubSdk = secret => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge2-sdk-'))
  const pkg = path.join(dir, '@aws-sdk', 'client-secrets-manager')

  fs.mkdirSync(pkg, { recursive: true })
  fs.writeFileSync(
    path.join(pkg, 'index.js'),
    `const secret = ${JSON.stringify(JSON.stringify(secret))}
class GetSecretValueCommand { constructor(input) { this.input = input } }
class SecretsManagerClient {
  constructor(config) { this.config = config }
  async send(command) {
    if (!/^arn:aws:secretsmanager:us-east-1:/.test(command.input.SecretId)) throw new Error('unexpected secret ' + command.input.SecretId)
    if (this.config.region !== 'us-east-1') throw new Error('region not taken from the ARN')
    return { SecretString: secret }
  }
}
module.exports = { SecretsManagerClient, GetSecretValueCommand }
`
  )

  return dir
}

const ledger = () => Number(admin('select count(*) from forge2.schema_migrations'))
const migrationCount = fs.readdirSync(path.join(root, 'apps', 'web', 'supabase', 'migrations')).filter(file => /^\d{14}_.+\.sql$/.test(file)).length

const main = () => {
  admin(`select 1`, 'postgres')

  // 1. 1.0's schema, then no shim yet.
  process.env.FORGE_DB_CONTAINER = CONTAINER
  process.env.FORGE_1X_SOURCE_DATABASE = DB
  const sourceDb = require('../legacy-migration/dev-source-db.cjs')

  console.log(`Building 1.0's schema in ${DB} (about a minute)...`)
  console.log(`  ${sourceDb.build()} Forge 1.0 migrations applied.`)
  assert.match(migrate(['--dry-run'], { FORGE_2X_DATABASE_URL: ADMIN_URL }, { fail: true }), /platform shim is not in place/)

  // 2. The shim, as the administrator. Passwords are ops' job in production; these are local only.
  admin(fs.readFileSync(path.join(root, 'integration', 'aurora', '00_platform_shim.sql'), 'utf8'))
  admin(`alter role forge2_migrator password '${MIGRATOR_PASSWORD}';
    do $$ begin if not exists (select 1 from pg_roles where rolname = 'forge1x_reader') then create role forge1x_reader login; end if; end $$;
    alter role forge1x_reader password '${READER_PASSWORD}';
    grant usage on schema public to forge1x_reader;
    grant select on all tables in schema public to forge1x_reader;`)

  // 3. migrate-aurora.
  const dry = migrate(['--dry-run'], { FORGE_2X_DATABASE_URL: MIGRATOR_URL })

  assert.match(dry, new RegExp(`${migrationCount} migrations in this build; 0 already applied; ${migrationCount} to apply`))
  assert.match(dry, /Dry run: .* Nothing was changed/)
  assert.equal(ledger(), 0, 'a dry run writes nothing')

  assert.match(migrate([], { FORGE_2X_DATABASE_URL: url('forge1x_reader', READER_PASSWORD) }, { fail: true }), /not forge2_migrator or a member of it/)

  const first = migrate([], { FORGE_2X_DATABASE_URL: MIGRATOR_URL })

  assert.match(first, new RegExp(`Applied ${migrationCount} migration\\(s\\)`))
  assert.equal(ledger(), migrationCount)
  assert.equal(admin(`select count(*) from pg_class c where c.relnamespace = 'forge2'::regnamespace and c.relkind in ('r','v','m','S','p') and pg_get_userbyid(c.relowner) <> 'forge2_migrator'`), '0', 'forge2_migrator owns everything')
  assert.equal(admin(`select count(*) from pg_tables where schemaname = 'public' and tablename = 'tenants'`), '1', "1.0's tables are untouched")
  console.log(`migrate-aurora: ${migrationCount} migrations applied as forge2_migrator; dry run and wrong login checked.`)

  // Again, with the connection from a Secrets Manager secret (RDS's JSON, no sslmode in it: the container has no TLS).
  const sdk = stubSdk({ username: 'forge2_migrator', password: MIGRATOR_PASSWORD, host: 'localhost', port: 5432, dbname: DB, engine: 'postgres' })

  try {
    const again = migrate([], { FORGE_2X_DATABASE_SECRET_ARN: 'arn:aws:secretsmanager:us-east-1:000000000000:secret:forge-test-forge2-migrator', FORGE_2X_DATABASE_SSLMODE: 'disable', AWS_REGION: '', NODE_PATH: sdk })

    assert.match(again, /\(secret arn:aws:secretsmanager/)
    assert.match(again, new RegExp(`${migrationCount} already applied; 0 to apply`))
    assert.match(again, /Nothing to apply/)
  } finally {
    fs.rmSync(sdk, { recursive: true, force: true })
  }

  assert.equal(ledger(), migrationCount)
  console.log('migrate-aurora: second run (connection from a Secrets Manager secret) applied nothing.')

  // A failing migration: the one before it stays applied, it rolls back alone, nothing after it runs.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge2-migrations-'))

  try {
    for (const file of fs.readdirSync(path.join(root, 'apps', 'web', 'supabase', 'migrations'))) fs.copyFileSync(path.join(root, 'apps', 'web', 'supabase', 'migrations', file), path.join(dir, file))
    fs.writeFileSync(path.join(dir, '99990101000000_tools_test_ok.sql'), 'create table public.tools_test_ok (id int);\n')
    fs.writeFileSync(path.join(dir, '99990102000000_tools_test_bad.sql'), 'create table public.tools_test_bad (id int);\nselect 1 / 0;\n')
    fs.writeFileSync(path.join(dir, '99990103000000_tools_test_after.sql'), 'create table public.tools_test_after (id int);\n')

    const failed = migrate(['--migrations', dir], { FORGE_2X_DATABASE_URL: MIGRATOR_URL }, { fail: true })

    assert.match(failed, /Applied 1 of 3 migration\(s\) before stopping/)
    assert.match(failed, /99990102000000_tools_test_bad\.sql failed and was rolled back/)
    assert.match(failed, /division by zero/)
    assert.equal(admin(`select string_agg(version, ',' order by version) from forge2.schema_migrations where version like '9999%'`), '99990101000000')
    assert.equal(admin(`select concat_ws(',', to_regclass('forge2.tools_test_ok'), to_regclass('forge2.tools_test_bad'), to_regclass('forge2.tools_test_after'))`), 'forge2.tools_test_ok')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    admin(`drop table if exists forge2.tools_test_ok, forge2.tools_test_bad, forge2.tools_test_after; delete from forge2.schema_migrations where version like '9999%';`)
  }

  console.log('migrate-aurora: a failing migration stops the run and rolls back alone.')

  // 4. The copy, in the aurora layout.
  const copy = run(path.join(root, 'scripts', 'legacy-migration', 'legacy-migration-db.cjs'), [], toolEnv({
    FORGE_2X_LAYOUT: 'aurora',
    FORGE_2X_DATABASE_URL: MIGRATOR_URL,
    FORGE_1X_DATABASE_URL: READER_URL,
    FORGE_TEST_ADMIN_URL: ADMIN_URL
  }))

  assert.match(copy, /legacy-migration-db: all checks passed/)
  console.log('migrate-tenant: inventory, plan, apply, verify and switch passed on the aurora layout (1.0 read-only, 2.0 as forge2_migrator).')
}

try {
  main()
  console.log('aurora-tools-db: all checks passed')
} finally {
  if (!keep) {
    try {
      admin(`drop database if exists ${DB} with (force)`, 'postgres')
    } catch (failure) {
      console.error('Clean-up failed:', failure.stderr || failure.message)
    }
  }
}
