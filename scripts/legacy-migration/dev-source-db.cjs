#!/usr/bin/env node
/**
 * Builds an empty Forge 1.0 database for developing and testing the 1.0 → 2.0 copy: `forge1x_source` inside the local
 * Supabase container, with every 1.0 migration from legacy/forge-platform/packages/database/drizzle applied in order.
 * It is dropped and rebuilt each time. Local only.
 *
 *   node scripts/legacy-migration/dev-source-db.cjs [--keep]   (--keep: leave it alone if it already exists)
 */
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const CONTAINER = process.env.FORGE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
// FORGE_1X_SOURCE_DATABASE builds it under another name (scripts/aurora/aurora-tools-db.cjs puts 1.0 and 2.0 in one database, as on Aurora).
const DATABASE = process.env.FORGE_1X_SOURCE_DATABASE || 'forge1x_source'
const DRIZZLE = path.join(__dirname, '../../legacy/forge-platform/packages/database/drizzle')

const psql = (args, input) => execFileSync('docker', ['exec', '-i', CONTAINER, 'psql', '-X', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', ...args], { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })

const exists = () => psql(['-At', '-c', `select count(*) from pg_database where datname = '${DATABASE}'`]).trim() === '1'

const build = () => {
  psql(['-c', `drop database if exists ${DATABASE}`])
  // template0: the container's template1 carries a collation-version warning that blocks copying it.
  psql(['-c', `create database ${DATABASE} template template0`])

  // 1.0 makes its identity lookup function owned by this role; Supabase's postgres login must be a member to do that.
  psql(['-c', "do $$ begin if not exists (select 1 from pg_roles where rolname = 'forge_identity_lookup') then create role forge_identity_lookup nologin; end if; end $$;"])
  psql(['-c', 'grant forge_identity_lookup to postgres'])
  psql(['-d', DATABASE, '-c', 'grant create, usage on schema public to forge_identity_lookup'])

  const journal = JSON.parse(fs.readFileSync(path.join(DRIZZLE, 'meta/_journal.json'), 'utf8'))

  for (const entry of journal.entries) {
    const sql = fs.readFileSync(path.join(DRIZZLE, `${entry.tag}.sql`), 'utf8').replace(/--> statement-breakpoint/g, '')

    try {
      psql(['-d', DATABASE, '-f', '-'], sql)
    } catch (failure) {
      throw new Error(`1.0 migration ${entry.tag} failed:\n${failure.stderr}`)
    }
  }

  return journal.entries.length
}

if (require.main === module) {
  if (process.argv.includes('--keep') && exists()) console.log(`${DATABASE} already exists; kept.`)
  else console.log(`${DATABASE}: ${build()} Forge 1.0 migrations applied.`)
}

module.exports = { build, exists, DATABASE }
