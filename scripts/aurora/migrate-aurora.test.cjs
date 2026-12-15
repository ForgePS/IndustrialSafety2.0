// node --test scripts/aurora/migrate-aurora.test.cjs
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { loadMigrations, sameChecksum } = require('./migrate-aurora.cjs')
const { translateMigration } = require('../portability/sql.cjs')

const FILE = '20260101000000_example.sql'
// Comments and a multi-line statement: the shape whose line endings survived translation before.
const SQL = '-- A comment\n-- over two lines.\ncreate unique index if not exists example_uidx on forge2.example (a, b)\n  where a is not null;\n'

const dirWith = sql => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-aurora-'))
  fs.writeFileSync(path.join(dir, FILE), sql)
  return dir
}

test('a CRLF checkout and an LF checkout give the same checksum', () => {
  const [lf] = loadMigrations(dirWith(SQL))
  const [crlf] = loadMigrations(dirWith(SQL.replace(/\n/g, '\r\n')))

  assert.equal(crlf.checksum, lf.checksum)
  assert.equal(crlf.sql, lf.sql)
  assert.ok(!crlf.sql.includes('\r'))
})

test('a ledger row written from a CRLF checkout before the fix still matches', () => {
  const [migration] = loadMigrations(dirWith(SQL))
  const before = crypto.createHash('sha256').update(translateMigration(SQL.replace(/\n/g, '\r\n')).sql).digest('hex')

  assert.notEqual(before, migration.checksum)
  assert.ok(sameChecksum(migration, before))
  assert.ok(sameChecksum(migration, migration.checksum))
})

test('a migration whose SQL changed is still reported', () => {
  const [migration] = loadMigrations(dirWith(SQL))
  const [edited] = loadMigrations(dirWith(SQL.replace('a, b', 'a, b, c')))

  assert.ok(!sameChecksum(migration, edited.checksum))
  assert.ok(!sameChecksum(migration, edited.crlfChecksum))
})
