// node --test scripts/aurora/connection.test.cjs
const test = require('node:test')
const assert = require('node:assert/strict')

const { LAYOUTS, layoutNamed, toLayout, parseUrl, connectionFromSecret, resolveConnection, describe, pgOptions } = require('./connection.cjs')
const { buildScript, NO_TRANSACTION } = require('./migrate-aurora.cjs')

test('layouts', () => {
  assert.equal(layoutNamed(undefined), LAYOUTS.supabase)
  assert.equal(layoutNamed('AURORA'), LAYOUTS.aurora)
  assert.throws(() => layoutNamed('mysql'), /Unknown 2.0 database layout/)
})

test('toLayout rewrites qualified names in code and leaves string literals alone', () => {
  const sql = `insert into public.forge_legacy_links (target_table, note) values ('auth.users', 'see public.records; it''s auth.x');
select public.forge_identity_link_user('cognito', 's', 'a@b.c', 'A'); delete from auth.users where id = "public".x;
update public.forge_supply_counters set v = greatest(public.forge_supply_counters.v, 1) from public.${'t'} where x ~ '^FAS-(\\d)$';`
  const out = toLayout(sql, LAYOUTS.aurora)

  assert.match(out, /insert into forge2\.forge_legacy_links/)
  assert.match(out, /values \('auth\.users', 'see public\.records; it''s auth\.x'\)/)
  assert.match(out, /select forge2\.forge_identity_link_user\('cognito'/)
  assert.match(out, /delete from forge2_auth\.users/)
  assert.match(out, /greatest\(forge2\.forge_supply_counters\.v, 1\) from forge2\.t where x ~ '\^FAS-\(\\d\)\$'/)
  // A column or alias that merely ends in "public" is not a schema.
  assert.equal(toLayout('select x.is_public.y, my_auth.z', LAYOUTS.aurora), 'select x.is_public.y, my_auth.z')
  assert.equal(toLayout(sql, LAYOUTS.supabase), sql)
})

test('URLs keep the password out of the URL', () => {
  const { url, password } = parseUrl('postgresql://forge2_migrator:p%40ss%3Aword@db.internal:5432/forge?sslmode=require')

  assert.equal(password, 'p@ss:word')
  assert.equal(url, 'postgresql://forge2_migrator@db.internal:5432/forge?sslmode=require')
  assert.throws(() => parseUrl('mysql://x@y/z'), /postgresql:\/\//)
})

test('secrets: RDS JSON, a URL, and overrides', () => {
  const rds = connectionFromSecret(JSON.stringify({ username: 'forge2_migrator', password: 'pa ss/@', host: 'aurora.cluster-x.us-east-1.rds.amazonaws.com', port: 5432, dbname: 'forge', engine: 'postgres' }))

  assert.equal(rds.url, 'postgresql://forge2_migrator@aurora.cluster-x.us-east-1.rds.amazonaws.com:5432/forge?sslmode=require')
  assert.equal(rds.password, 'pa ss/@')

  // A secret with only the login: host and database come from the task's environment.
  const loginOnly = connectionFromSecret(JSON.stringify({ username: 'forge1x_reader', password: 'x' }), { host: 'h', dbname: 'forge', sslmode: 'verify-full' })

  assert.equal(loginOnly.url, 'postgresql://forge1x_reader@h:5432/forge?sslmode=verify-full')
  assert.throws(() => connectionFromSecret(JSON.stringify({ username: 'u', password: 'p' })), /no host/)
  assert.throws(() => connectionFromSecret('not json'), /neither/)
  assert.equal(connectionFromSecret('postgresql://u:p@h/db', { dbname: 'other' }).url, 'postgresql://u@h/other')
})

test('resolveConnection reads env or a secret, never both', async () => {
  const reads = []
  const secretReader = async arn => {
    reads.push(arn)

    return JSON.stringify({ username: 'u', password: 'p', host: 'h', dbname: 'd' })
  }

  assert.equal(await resolveConnection('FORGE_2X_DATABASE', { env: {}, secretReader }), null)

  const fromUrl = await resolveConnection('FORGE_2X_DATABASE', { env: { SUPABASE_DB_URL: 'postgresql://postgres:pw@127.0.0.1:54322/postgres' }, fallbackUrlVars: ['SUPABASE_DB_URL'], secretReader })

  assert.equal(fromUrl.source, 'SUPABASE_DB_URL')
  assert.equal(fromUrl.password, 'pw')

  const fromSecret = await resolveConnection('FORGE_2X_DATABASE', { env: { FORGE_2X_DATABASE_SECRET_ARN: 'arn:aws:secretsmanager:us-east-1:1:secret:x', FORGE_2X_DATABASE_PORT: '6543' }, secretReader })

  assert.deepEqual(reads, ['arn:aws:secretsmanager:us-east-1:1:secret:x'])
  assert.equal(fromSecret.url, 'postgresql://u@h:6543/d?sslmode=require')
  assert.equal(describe(fromSecret), 'u@h:6543/d (secret arn:aws:secretsmanager:us-east-1:1:secret:x)')
  assert.doesNotMatch(describe(fromSecret), /\bp\b/)

  await assert.rejects(resolveConnection('FORGE_2X_DATABASE', { env: { FORGE_2X_DATABASE_SECRET_ARN: 'arn', FORGE_2X_DATABASE_URL: 'postgresql://x' }, secretReader }), /not both/)
})

test('session settings go through PGOPTIONS', () => {
  assert.equal(pgOptions({ search_path: 'forge2, forge2_ext', role: undefined, 'app.current_tenant_id': 'abc' }), '-c search_path=forge2,forge2_ext -c app.current_tenant_id=abc')
  assert.equal(pgOptions({}, '-c statement_timeout=0'), '-c statement_timeout=0')
})

test('migrate-aurora script: lock, a transaction per migration with its ledger row', () => {
  const script = buildScript([
    { version: '20260101000000', name: 'one', sql: 'create table forge2.a (id int)', checksum: 'c1', transaction: true },
    { version: '20260102000000', name: "it's two", sql: 'create index concurrently i on forge2.a (id)', checksum: 'c2', transaction: false }
  ])

  assert.match(script, /^\\set ON_ERROR_STOP 1\nset role forge2_migrator;\nset search_path = forge2, forge2_ext;\ndo \$lock\$/)
  assert.match(script, /begin;\ncreate table forge2\.a \(id int\)\n;\ninsert into forge2\.schema_migrations \(version, name, checksum\) values \('20260101000000', 'one', 'c1'\);\ncommit;/)
  assert.match(script, /create index concurrently i on forge2\.a \(id\)\n;\ninsert into forge2\.schema_migrations \(version, name, checksum\) values \('20260102000000', 'it''s two', 'c2'\);\n\\echo/)
  assert.ok(NO_TRANSACTION.test('create index concurrently x on y (z)'))
  assert.ok(!NO_TRANSACTION.test('create index x on y (z)'))
})

test('the copy keeps its mapping and reports in a folder or under an S3 prefix', async () => {
  const Module = require('module')
  const objects = new Map()
  const command = name =>
    class {
      constructor(input) {
        this.name = name
        this.input = input
      }
    }
  const fake = {
    S3Client: class {
      async send({ name, input }) {
        const key = `${input.Bucket}/${input.Key}`

        if (name === 'put') return objects.set(key, input.Body)
        if (!objects.has(key)) throw Object.assign(new Error('NotFound'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } })

        return name === 'head' ? {} : { Body: { transformToString: async () => objects.get(key) } }
      }
    },
    HeadObjectCommand: command('head'),
    GetObjectCommand: command('get'),
    PutObjectCommand: command('put')
  }
  const load = Module._load

  Module._load = function (request, ...rest) {
    return request === '@aws-sdk/client-s3' ? fake : load.call(this, request, ...rest)
  }

  try {
    const files = require('./files.cjs')
    const map = files.join('s3://forge-docs/forge2/migration-runs/prm', 'tenant-map.json')

    assert.equal(map, 's3://forge-docs/forge2/migration-runs/prm/tenant-map.json')
    assert.equal(files.join('.legacy-migration', 'x.json'), require('path').join('.legacy-migration', 'x.json'))
    assert.equal(await files.exists(map), false)
    await files.write(map, '{"a":1}')
    assert.equal(await files.exists(map), true)
    assert.equal(await files.read(map), '{"a":1}')
    assert.deepEqual([...objects.keys()], ['forge-docs/forge2/migration-runs/prm/tenant-map.json'])
    await assert.rejects(files.read('s3://forge-docs'), /names a bucket/)
  } finally {
    Module._load = load
  }
})

test('a script piped to psql goes through a temp file, removed afterwards', () => {
  const { scriptFromFile } = require('./connection.cjs')
  const fs = require('fs')
  const script = scriptFromFile(['-q', '-v', 'ON_ERROR_STOP=1', '-f', '-'], 'select 1;')

  assert.equal(script.input, undefined)
  assert.deepEqual(script.args.slice(0, 4), ['-q', '-v', 'ON_ERROR_STOP=1', '-f'])
  assert.notEqual(script.args[4], '-')
  assert.equal(fs.readFileSync(script.args[4], 'utf8'), 'select 1;')
  script.cleanup()
  assert.equal(fs.existsSync(script.args[4]), false)

  // Without a piped script nothing changes.
  const query = ['-At', '-c', 'select 1']

  assert.deepEqual(scriptFromFile(query, undefined).args, query)
  assert.deepEqual(scriptFromFile(['-f', 'x.sql'], 'ignored').args, ['-f', 'x.sql'])
})

test('psql stopping part way through a large script reports its own error, not EPIPE', { skip: !process.env.FORGE_TEST_DATABASE_URL && 'set FORGE_TEST_DATABASE_URL to run against a database' }, () => {
  const { runPsql } = require('./connection.cjs')
  const big = 'select 1;\n'.repeat(5_000_000) // ~50 MB, well past a pipe buffer
  const script = `begin;\nselect 1/0;\n${big}commit;\n`

  assert.throws(() => runPsql({ url: process.env.FORGE_TEST_DATABASE_URL }, ['-q', '-v', 'ON_ERROR_STOP=1', '-f', '-'], { input: script }), error => {
    assert.match(error.message, /division by zero/)
    assert.doesNotMatch(error.message, /EPIPE/)

    return true
  })
})
