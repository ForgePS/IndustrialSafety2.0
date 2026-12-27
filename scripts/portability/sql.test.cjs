// Unit tests for the Supabase -> Aurora migration translator. Run: node --test scripts/portability/sql.test.cjs
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { translateMigration, statements } = require('./sql.cjs')

const t = sql => translateMigration(sql).sql

test('schema-qualified names move to the forge2 schemas', () => {
  assert.equal(t('create table public.forge_x (id uuid references auth.users(id));'), 'create table forge2.forge_x (id uuid references forge2_auth.users(id));')
  assert.equal(t('grant select on table "public"."users" to service_role;'), 'grant select on table "forge2"."users" to forge2_service;')
  assert.equal(t('select embedding extensions.vector(1536);'), 'select embedding forge2_ext.vector(1536);')
})

test('the PUBLIC pseudo-role and data values named public are left alone', () => {
  assert.equal(t('revoke all on function public.f() from public, anon, authenticated;'), 'revoke all on function forge2.f() from public, forge2_anon, forge2_authenticated;')
  assert.equal(t("check (visibility in ('public','internal'));"), "check (visibility in ('public','internal'));")
})

test('search_path settings are rewritten in both spellings', () => {
  assert.equal(t('alter function f() set search_path = public, auth;'), 'alter function f() set search_path = forge2, forge2_auth;')
  assert.equal(t("create function f() returns int language sql SET search_path TO 'public' AS $f$ select 1 $f$;"), "create function f() returns int language sql SET search_path TO 'forge2' AS $f$ select 1 $f$;")
})

test('function bodies are translated, string literals inside them only when qualified', () => {
  const out = t("create function public.f() returns uuid language plpgsql as $$ begin perform 'public'; perform 'public.forge_x'::regclass; return auth.uid(); end $$;")

  assert.match(out, /create function forge2\.f\(\)/)
  assert.match(out, /perform 'public';/)
  assert.match(out, /perform 'forge2\.forge_x'::regclass/)
  assert.match(out, /return forge2_auth\.uid\(\)/)
})

test('Supabase-only statements are dropped, with the reason recorded', () => {
  const { sql, dropped } = translateMigration("insert into storage.buckets (id, name) values ('forge-x', 'forge-x');\ncreate table public.a (id int);\ngrant select on public.a to supabase_auth_admin;")

  assert.equal(dropped.length, 2)
  assert.deepEqual(
    dropped.map(item => item.reason),
    ['Supabase Storage (files move to S3)', 'Supabase internal role']
  )
  assert.match(sql, /create table forge2\.a \(id int\);/)
})

test('tenant lifecycle storage grants tolerate the function being dropped on Aurora', () => {
  const migration = fs.readFileSync(path.join(__dirname, '../../apps/web/supabase/migrations/20270531110000_forge_tenant_lifecycle.sql'), 'utf8')
  const { sql } = translateMigration(migration)

  assert.doesNotMatch(sql, /create or replace function forge2\.forge_tenant_storage_objects/)
  assert.doesNotMatch(sql, /'forge_tenant_storage_objects\(uuid, uuid\)'/)
  assert.match(sql, /if to_regprocedure\('forge2\.forge_tenant_storage_objects\(uuid, uuid\)'\) is not null then/)
  assert.match(sql, /revoke all on function forge2\.forge_tenant_storage_objects\(uuid, uuid\) from public, forge2_anon, forge2_authenticated;/)
  assert.match(sql, /grant execute on function forge2\.forge_tenant_storage_objects\(uuid, uuid\) to forge2_service;/)
})

test('tenant export discovers the schema from the organizations table on both platforms', () => {
  const migration = fs.readFileSync(path.join(__dirname, '../../apps/web/supabase/migrations/20270621110000_forge_tenant_export_schema.sql'), 'utf8')
  const { sql, dropped } = translateMigration(migration)

  assert.match(migration, /where r\.oid = 'public\.organizations'::regclass/)
  assert.match(sql, /where r\.oid = 'forge2\.organizations'::regclass/)
  assert.match(sql, /c\.table_schema = \(\s*select n\.nspname/)
  assert.deepEqual(dropped, [])
})

test('portability exceptions apply only to the unchanged historical statements', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-portability-'))

  try {
    const scripts = path.join(root, 'scripts/portability')
    const migrations = path.join(root, 'apps/web/supabase/migrations')

    fs.mkdirSync(scripts, { recursive: true })
    fs.mkdirSync(migrations, { recursive: true })
    for (const file of ['check-portability.cjs', 'sql.cjs', 'baseline.json']) fs.copyFileSync(path.join(__dirname, file), path.join(scripts, file))

    const file = '20270531110000_forge_tenant_lifecycle.sql'
    const original = fs.readFileSync(path.join(__dirname, '../../apps/web/supabase/migrations', file), 'utf8')
    const fixture = path.join(migrations, file)
    const check = () => spawnSync(process.execPath, [path.join(scripts, 'check-portability.cjs')], { encoding: 'utf8' })

    fs.writeFileSync(fixture, original)
    assert.equal(check().status, 0)
    fs.writeFileSync(fixture, original.replace('limit 5000;', 'limit 4999;'))
    assert.match(check().stderr, /\[storage-objects\][\s\S]*\[translate\]/)
    fs.writeFileSync(fixture, original.replace("c.table_schema = 'public'", "c.table_schema = 'public'::text"))
    assert.match(check().stderr, /\[schema-lookup\]/)
    fs.writeFileSync(fixture, original)
    fs.writeFileSync(path.join(migrations, '20270621120000_new_storage.sql'), statements(original)[20])
    assert.match(check().stderr, /20270621120000_new_storage\.sql[\s\S]*\[storage-objects\]/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('statement splitting ignores semicolons in strings, comments and dollar bodies', () => {
  const parts = statements("select ';'; -- a; b\ncreate function f() returns int as $$ select 1; select 2; $$ language sql; /* x; */ select 3;")

  assert.equal(parts.length, 3)
})

test('column names that contain role words are not renamed', () => {
  assert.equal(t('select is_authenticated, anon_count from public.t;'), 'select is_authenticated, anon_count from forge2.t;')
})

test('schema and extension creation the shim already provides is dropped', () => {
  const { sql, dropped } = translateMigration('create schema if not exists extensions;\ncreate extension if not exists vector with schema extensions;\ncreate extension if not exists pg_cron;\ncreate table public.a (id int);')

  assert.equal(dropped.length, 2)
  assert.ok(dropped.every(item => item.reason === 'provided by the platform shim'))
  assert.match(sql, /create extension if not exists pg_cron;/)
  assert.match(sql, /create table forge2\.a/)
})

test('format() templates with qualified names are translated', () => {
  const { sql } = translateMigration("do $$ begin execute format('alter table public.%I enable row level security', 'x'); execute 'select * from public.\"y\"'; end $$;")

  assert.match(sql, /'alter table forge2\.%I enable row level security'/)
  assert.match(sql, /'select \* from forge2\."y"'/)
})

test('quoted roles and schema-name grants are translated; the PUBLIC pseudo-role stays', () => {
  const { sql } = translateMigration('grant select on table "public"."billing" to "anon";\ngrant usage, select on all sequences in schema public to service_role;\nalter default privileges in schema "public" grant select on tables to authenticated;\nrevoke all on schema public from public;')

  assert.match(sql, /grant select on table "forge2"\."billing" to "forge2_anon";/)
  assert.match(sql, /grant usage, select on all sequences in schema forge2 to forge2_service;/)
  assert.match(sql, /alter default privileges in schema "forge2" grant select on tables to forge2_authenticated;/)
  assert.match(sql, /revoke all on schema forge2 from public;/)
})

test('grant and revoke strings run with execute get their roles translated; role names as data stay', () => {
  const { sql } = translateMigration(
    "do $$ begin execute format('revoke all on public.%I from anon, authenticated', 't'); execute format('revoke all on function %s from public, anon', 'f'); execute 'grant usage on all sequences in schema public to service_role'; insert into public.a (aud) values ('authenticated'); end $$;"
  )

  assert.match(sql, /'revoke all on forge2\.%I from forge2_anon, forge2_authenticated'/)
  assert.match(sql, /'revoke all on function %s from public, forge2_anon'/)
  assert.match(sql, /'grant usage on all sequences in schema forge2 to forge2_service'/)
  assert.match(sql, /values \('authenticated'\)/)
})
