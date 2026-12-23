/**
 * Port slice 40 (Document Control from 1.0, documents on equipment): database contract checks. A version can be read
 * where 1.0 stored it and nowhere else new; equipment and document must be the company's; a document is on a piece of
 * equipment once; browsers can't reach the links directly.
 * The copy itself is checked end to end by scripts/legacy-migration/legacy-migration-db.cjs.
 * Run: node apps/web/tests/port-s40-documents-copy-db.cjs   (needs Docker for the local database)
 */
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const uuid = n => `40000000-0000-4000-8000-00000000000${n}`
const [DOC, VERSION, ASSET, OTHER_ORG, OTHER_DOC] = [1, 2, 3, 4, 5].map(uuid)

/** Runs SQL as the database owner (rolled back) and returns its output, or throws with the database's message. */
const sql = text => {
  try {
    return execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-X', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt'], { input: `begin;\n${text}\nrollback;\n`, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
  } catch (error) {
    throw new Error(String(error.stderr || error.message))
  }
}

const SETUP = `
  insert into public.organizations (id, name, slug, created_by) select '${OTHER_ORG}', 'Slice 40 other', 'slice-40-other', created_by from public.organizations where id = '${ORG}';
  insert into public.forge_documents (id, organization_id, document_number, name) values ('${DOC}', '${ORG}', 'S40-TEST', 'Manual'), ('${OTHER_DOC}', '${OTHER_ORG}', 'S40-TEST', 'Other');
  insert into public.forge_assets (id, organization_id, asset_number, name) values ('${ASSET}', '${ORG}', 'S40-ASSET', 'Lift');`
const version = extra => `insert into public.forge_document_versions (id, organization_id, document_id, version_number, file_name, content_type, size_bytes, storage_path${extra ? ', storage_bucket' : ''}) values ('${VERSION}', '${ORG}', '${DOC}', 1, 'a.pdf', 'application/pdf', 10, 'x'${extra ? `, '${extra}'` : ''});`
const link = (document = DOC) => `insert into public.forge_asset_documents (organization_id, asset_id, document_id) values ('${ORG}', '${ASSET}', '${document}');`

assert.equal(sql(`${SETUP}${version()} select storage_bucket from public.forge_document_versions where id = '${VERSION}';`), 'forge-documents', 'an upload to 2.0 is in 2.0 storage')
assert.equal(sql(`${SETUP}${version('forge-1x-documents')} select storage_bucket from public.forge_document_versions where id = '${VERSION}';`), 'forge-1x-documents')
assert.throws(() => sql(`${SETUP}${version('forge-dot')}`), /storage_bucket_check/)
assert.equal(sql(`${SETUP}${link()} delete from public.forge_documents where id = '${DOC}'; select count(*) from public.forge_asset_documents where asset_id = '${ASSET}';`), '0', 'a deleted document leaves the equipment')
assert.throws(() => sql(`${SETUP}${link()}${link()}`), /duplicate key/)
assert.throws(() => sql(`${SETUP}${link(OTHER_DOC)}`), /document is not in this organization/)
assert.throws(() => sql(`${SETUP}insert into public.forge_asset_documents (organization_id, asset_id, document_id) values ('${OTHER_ORG}', '${ASSET}', '${OTHER_DOC}');`), /equipment is not in this organization/)
assert.throws(() => sql('set local role authenticated; select * from public.forge_asset_documents;'), /permission denied/)
assert.equal(sql(`select pg_get_constraintdef(oid) ~ 'documents' and pg_get_constraintdef(oid) ~ 'dot' from pg_constraint where conname = 'forge_legacy_module_cutover_module_check';`), 't')
console.log('port-s40 documents copy: database checks passed')
