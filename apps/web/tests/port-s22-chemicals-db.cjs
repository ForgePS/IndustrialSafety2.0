/**
 * Port slice 22 (chemical safety): database contract checks.
 * Catalog validation (CAS check digit, flammable category, signal word, percentages), numbering and storage groups;
 * SDS revisions (sources, dates, older refused, current flag, review date), approval / restriction / rejection and
 * confirming the SDS; containers (validation, approval and restricted locations), incompatible storage, flammable liquid
 * limits (cabinet 60 gal, Category 1 outside 25 gal), blocking, standing, counts, emptying and disposal with history;
 * exposure samples (limits, action level, CAPA link); guards (workflow only, append-only, one company); no direct
 * access for signed-in users; permissions, grants, menu and the SDS bucket.
 * Port slice 22c: the corrective action record link and its backfill; Tier II daily amounts rebuilt from the history
 * (weights, volumes through the specific gravity, skipped units), range codes, thresholds and EHS (by CAS, under the
 * TPQ, by hand); training gaps in standing (missing, expired, current) and the HazCom course.
 * Run: node apps/web/tests/port-s22-chemicals-db.cjs   (needs Docker for the local database)
 */
const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

for (const name of ['.env.local', '.env']) {
  const envPath = path.join(__dirname, '..', name)

  if (!fs.existsSync(envPath)) continue
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)

    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^"|"$/g, '')
  }
}

const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const ANON_KEY = process.env.ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const OTHER_ORG = '40000000-0000-4000-8000-000000000100'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const OTHER_LOCATION = '40000000-0000-4000-8000-000000000300'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const USER = '20000000-0000-4000-8000-000000000002'
const RUN = Date.now().toString().slice(-7)
const TAG = `DB-S22 ${RUN}`

async function request(pathname, options = {}) {
  const token = options.token || SERVICE_ROLE_KEY
  const response = await fetch(API_URL + pathname, {
    method: options.method || 'GET',
    headers: { apikey: options.token ? ANON_KEY : SERVICE_ROLE_KEY, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: options.body ? JSON.stringify(options.body) : undefined
  })
  const text = await response.text()
  let data = null

  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }

  return { status: response.status, data }
}

const rest = (table, query = '', options = {}) => request('/rest/v1/' + table + (query ? '?' + query : ''), options)
const rpc = (fn, body, options = {}) => request('/rest/v1/rpc/' + fn, { ...options, method: 'POST', body })

async function ok(promise, label) {
  const result = await promise

  if (result.status >= 300) throw new Error(label + ' failed: ' + result.status + ' ' + JSON.stringify(result.data))

  return result.data
}

async function fails(promise, pattern, label) {
  const result = await promise

  assert.ok(result.status >= 400, label + ' should fail but returned ' + result.status + ' ' + JSON.stringify(result.data))
  assert.match(String(result.data?.message || JSON.stringify(result.data)), pattern, label)
}

async function signIn(email) {
  const response = await fetch(API_URL + '/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'ForgeDev2!' })
  })
  const data = await response.json()

  if (!data.access_token) throw new Error('Sign-in failed for ' + email)

  return data
}

const insert = (table, body, label) => ok(rest(table, '', { method: 'POST', body }), label).then(rows => rows[0])
const post = (table, body) => rest(table, '', { method: 'POST', body })
const patch = (table, query, body) => rest(table, query, { method: 'PATCH', body })

/** Run SQL as supabase_admin in the local database (test setup and clean-up only). */
const psql = sql => execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] })

const isoDay = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86400_000).toISOString().slice(0, 10)

const save = (data, components = [], id = null, org = ORG) =>
  rpc('forge_chemical_save', { p_organization_id: org, p_actor_user_id: ADMIN, p_chemical_id: id, p_data: { ...data, product_name: data.product_name === '' ? '' : `${TAG} ${data.product_name}` }, p_components: components })
const review = (id, decision, extra = {}) =>
  rpc('forge_chemical_review', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_chemical_id: id, p_decision: decision, p_note: extra.note ?? null, p_conditions: extra.conditions ?? null, p_allowed_location_ids: extra.locations ?? [] })
const addSds = (id, data) => rpc('forge_chemical_add_sds', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_chemical_id: id, p_data: data })
const container = (data, id = null) => rpc('forge_chemical_container_save', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_container_id: id, p_data: data })
const standing = id => ok(rpc('forge_chemical_standing', { p_organization_id: ORG, p_chemical_id: id }), 'standing')
const problemsAt = async area => (await ok(rpc('forge_chemical_storage_problems', { p_organization_id: ORG, p_location_id: LOCATION }), 'storage problems')).filter(p => p.area === area.toLowerCase())
const chemical = async id => (await ok(rest('forge_chemicals', `id=eq.${id}&select=*`), 'chemical'))[0]
const settings = body => psql(`insert into public.forge_chemical_settings (organization_id, ${Object.keys(body).join(', ')}) values ('${ORG}', ${Object.values(body).map(v => `'${v}'`).join(', ')})
  on conflict (organization_id) do update set ${Object.keys(body).map(k => `${k} = excluded.${k}`).join(', ')};`)

const capa = title =>
  psql(
    `begin; set local session_replication_role = replica;
     insert into public.forge_corrective_actions (organization_id, action_number, title, source_type) values ('${ORG}', '${TAG}-' || substr(md5(random()::text), 1, 6), '${title.replace(/'/g, "''")}', 'chemical_safety') returning id;
     commit;`
  ).trim().split(/\s+/)[0]

const ACETONE = { product_name: 'Acetone', manufacturer: 'Acme', signal_word: 'danger', pictograms: ['flammable', 'irritant'], hazard_classes: ['flammable_liquid', 'eye_damage'], flammable_category: 2 }
const ETHER = { product_name: 'Ether', signal_word: 'danger', pictograms: ['flammable'], hazard_classes: ['flammable_liquid'], flammable_category: 1 }
const BLEACH = { product_name: 'Bleach', signal_word: 'danger', pictograms: ['corrosive', 'oxidizer'], hazard_classes: ['skin_corrosion', 'oxidizer'], corrosive_kind: 'base' }

async function main() {
  if (!API_URL || !SERVICE_ROLE_KEY || !ANON_KEY) throw new Error('Set the Supabase URL and keys (see docs/LOCAL_DEVELOPMENT.md).')

  const user = await signIn('user@forge2.local')
  const savedSettings = psql(`select row_to_json(s) from public.forge_chemical_settings s where organization_id = '${ORG}';`).trim()

  psql(`delete from public.forge_chemical_settings where organization_id = '${ORG}';`)
  const person = await insert('forge_personnel', { organization_id: ORG, first_name: 'Sam', last_name: TAG, employment_status: 'active', location_id: LOCATION }, 'personnel')
  const AREA = `${TAG} Paint room`

  try {
    // -----------------------------------------------------------------------
    // Catalog: validation, numbering, storage groups
    // -----------------------------------------------------------------------
    await fails(save({ product_name: '' }), /product name/, 'no name')
    await fails(save({ product_name: 'x', hazard_classes: ['flammable_liquid'] }), /category/, 'flammable without category')
    await fails(save({ product_name: 'x', pictograms: ['flammable'] }), /signal word/, 'pictogram without signal word')
    await fails(save({ product_name: 'x' }, [{ name: 'Water', cas_number: '7732-18-4' }]), /not a valid CAS number/, 'bad CAS')
    await fails(save({ product_name: 'x' }, [{ name: 'a', percent_min: 60 }, { name: 'b', percent_min: 50 }]), /more than 100%/, 'percentages over 100')

    const acetoneId = await ok(save(ACETONE, [{ name: 'Acetone', cas_number: '67-64-1', percent_min: 99, percent_max: 100, osha_pel: '1000 ppm', acgih_tlv: '250 ppm' }]), 'acetone')
    const etherId = await ok(save(ETHER), 'ether')
    const bleachId = await ok(save(BLEACH, [{ name: 'Sodium hypochlorite', cas_number: '7681-52-9', percent_min: 5, percent_max: 10 }]), 'bleach')
    const acetone = await chemical(acetoneId)

    assert.equal(acetone.status, 'requested')
    assert.match(acetone.chemical_number, /^CH-\d{4}$/)
    assert.deepEqual(acetone.storage_groups, ['flammable'])
    assert.deepEqual((await chemical(bleachId)).storage_groups, ['base', 'oxidizer'])
    const numbers = [acetone, await chemical(etherId), await chemical(bleachId)].map(c => Number(c.chemical_number.slice(3)))

    assert.deepEqual(numbers, [numbers[0], numbers[0] + 1, numbers[0] + 2])
    const components = await ok(rest('forge_chemical_components', `chemical_id=eq.${acetoneId}&select=name,cas_number`), 'components')

    assert.deepEqual(components, [{ name: 'Acetone', cas_number: '67-64-1' }])
    // Editing replaces the ingredients.
    await ok(save(ACETONE, [], acetoneId), 'edit acetone')
    assert.equal((await ok(rest('forge_chemical_components', `chemical_id=eq.${acetoneId}&select=id`), 'components')).length, 0)
    console.log('ok - catalog validation, numbering and storage groups')

    // -----------------------------------------------------------------------
    // SDS and approval
    // -----------------------------------------------------------------------
    await fails(container({ chemical_id: acetoneId, location_id: LOCATION, area: AREA, size: 1, unit: 'gal' }), /waiting for approval/, 'container before approval')
    await fails(review(acetoneId, 'approve'), /safety data sheet before approving/, 'approve without SDS')
    await fails(addSds(acetoneId, { revision_date: isoDay(5), url: 'https://example.com/a.pdf' }), /future/, 'future SDS')
    await fails(addSds(acetoneId, { revision_date: '2025-01-01' }), /Upload the SDS file/, 'SDS without source')
    await fails(addSds(acetoneId, { revision_date: '2025-01-01', url: 'https://example.com/a.pdf', storage_path: `${ORG}/x.pdf` }), /Upload the SDS file/, 'SDS with two sources')
    await fails(addSds(acetoneId, { revision_date: '2025-01-01', storage_path: `${OTHER_ORG}/x.pdf` }), /belong to this company/, 'SDS path of another company')
    const sds1 = await ok(addSds(acetoneId, { revision_date: '2025-01-01', url: 'https://example.com/a.pdf' }), 'sds 1')

    await fails(addSds(acetoneId, { revision_date: '2024-06-01', url: 'https://example.com/old.pdf' }), /older than the current one/, 'older SDS')
    const sds2 = await ok(addSds(acetoneId, { revision_date: '2025-06-01', storage_path: `${ORG}/chemicals/acetone.pdf`, file_name: 'acetone.pdf' }), 'sds 2')
    const sheets = await ok(rest('forge_chemical_sds', `chemical_id=eq.${acetoneId}&select=id,is_current,superseded_at&order=created_at`), 'sds')

    assert.deepEqual(sheets.map(s => [s.id, s.is_current]), [[sds1, false], [sds2, true]])
    assert.ok(sheets[0].superseded_at)
    const reviewed = await chemical(acetoneId)

    assert.ok(reviewed.sds_review_due_on > isoDay(365 * 3 - 5))
    await fails(review(acetoneId, 'reject'), /Say why/, 'reject without reason')
    await ok(review(acetoneId, 'approve'), 'approve acetone')
    assert.equal((await chemical(acetoneId)).status, 'approved')
    await fails(review(acetoneId, 'reject', { note: 'x' }), /Only a requested chemical/, 'reject after approval')
    await fails(review(etherId, 'bogus'), /approve, restrict or reject/, 'bad decision')
    // Without the SDS rule, approval needs no sheet.
    settings({ require_sds_for_approval: false })
    await ok(review(etherId, 'approve'), 'approve ether without SDS')
    settings({ require_sds_for_approval: true })
    await ok(addSds(bleachId, { revision_date: '2025-02-01', url: 'https://example.com/b.pdf' }), 'bleach sds')
    await fails(review(bleachId, 'restrict'), /conditions of use or the locations/, 'restrict with nothing')
    await fails(review(bleachId, 'restrict', { locations: [OTHER_LOCATION] }), /locations in this company/, 'restrict to another company location')
    await ok(review(bleachId, 'restrict', { conditions: 'Sanitation crew only', locations: [LOCATION] }), 'restrict bleach')
    const bleach = await chemical(bleachId)

    assert.equal(bleach.status, 'restricted')
    assert.deepEqual(bleach.allowed_location_ids, [LOCATION])
    // Confirming the SDS moves the review date.
    psql(`begin; set local session_replication_role = replica; update public.forge_chemicals set sds_review_due_on = '2020-01-01' where id = '${acetoneId}'; commit;`)
    assert.match((await standing(acetoneId)).problems.join('|'), /SDS review overdue/)
    await ok(rpc('forge_chemical_confirm_sds', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_chemical_id: acetoneId, p_note: 'Checked the manufacturer site' }), 'confirm sds')
    assert.deepEqual((await standing(acetoneId)).problems, [])
    await fails(rpc('forge_chemical_confirm_sds', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_chemical_id: etherId, p_note: null }), /no SDS to confirm/, 'confirm without SDS')
    assert.deepEqual((await standing(etherId)).problems, ['No safety data sheet on file.'])
    console.log('ok - SDS revisions, approval, restriction and review dates')

    // -----------------------------------------------------------------------
    // Containers, storage compatibility and flammable limits
    // -----------------------------------------------------------------------
    await fails(container({ chemical_id: bleachId, location_id: OTHER_LOCATION, area: AREA, size: 1, unit: 'gal' }), /location/, 'other company location')
    await fails(container({ chemical_id: acetoneId, location_id: LOCATION, area: '', size: 1, unit: 'gal' }), /Name the room/, 'no area')
    await fails(container({ chemical_id: acetoneId, location_id: LOCATION, area: AREA, size: 0, unit: 'gal' }), /size/, 'no size')
    await fails(container({ chemical_id: acetoneId, location_id: LOCATION, area: AREA, size: 1, unit: 'barrel' }), /unit/, 'bad unit')
    await fails(container({ chemical_id: acetoneId, location_id: LOCATION, area: AREA, size: 1, unit: 'gal', received_on: isoDay(3) }), /received date/, 'future received')
    const a1 = await ok(container({ chemical_id: acetoneId, location_id: LOCATION, area: AREA, storage_type: 'shelf', container_count: 4, size: 5, unit: 'gal' }), 'acetone drums')

    assert.deepEqual(await problemsAt(AREA), [])
    const b1 = await ok(container({ chemical_id: bleachId, location_id: LOCATION, area: ` ${AREA.toUpperCase()} `, size: 1, unit: 'gal', secondary_container: true, labeled: false }), 'bleach jug')
    const mixed = await problemsAt(AREA)

    assert.deepEqual(mixed.map(p => p.kind), ['incompatible'])
    assert.match(mixed[0].message, /^Flammables \(.*Acetone\) stored with oxidizers \(.*Bleach\)\. Keep them apart\.$/)
    // Category 1 outside a cabinet: 30 gal is over 25.
    const e1 = await ok(container({ chemical_id: etherId, location_id: LOCATION, area: `${AREA} 2`, storage_type: 'shelf', container_count: 6, size: 5, unit: 'gal' }), 'ether on shelf')

    assert.deepEqual((await problemsAt(`${AREA} 2`)).map(p => p.message), ['30.0 gal of Category 1 flammable liquids outside a flammable cabinet or storage room; the limit is 25 gal.'])
    // Moving it into a cabinet clears that; 65 gal of Category 1-3 in one cabinet is over 60.
    await ok(container({ chemical_id: etherId, location_id: LOCATION, area: `${AREA} 2`, storage_type: 'flammable_cabinet', container_count: 6, size: 5, unit: 'gal' }, e1), 'ether into cabinet')
    assert.deepEqual(await problemsAt(`${AREA} 2`), [])
    await ok(container({ chemical_id: acetoneId, location_id: LOCATION, area: `${AREA} 2`, storage_type: 'flammable_cabinet', container_count: 35, size: 1, unit: 'gal' }), 'acetone in cabinet')
    assert.deepEqual((await problemsAt(`${AREA} 2`)).map(p => p.message), ['Flammable cabinet holds 65.0 gal of Category 1-3 flammable liquids; the limit is 60 gal.'])
    // Liters count too; a storage room has no area limit.
    await ok(container({ chemical_id: acetoneId, location_id: LOCATION, area: `${AREA} 3`, storage_type: 'inside_storage_room', container_count: 1000, size: 1, unit: 'L' }), 'storage room')
    assert.deepEqual(await problemsAt(`${AREA} 3`), [])

    // Blocking: a new container that adds a problem is refused; one that adds none is allowed.
    settings({ block_storage_problems: true })
    await fails(container({ chemical_id: etherId, location_id: LOCATION, area: AREA, container_count: 1, size: 1, unit: 'gal', storage_type: 'flammable_cabinet' }), /Flammables .* stored with oxidizers/, 'blocked incompatible')
    await fails(container({ chemical_id: etherId, location_id: LOCATION, area: `${AREA} 4`, container_count: 26, size: 1, unit: 'gal' }), /Category 1 flammable liquids outside/, 'blocked over limit')
    await ok(container({ chemical_id: etherId, location_id: LOCATION, area: `${AREA} 4`, container_count: 2, size: 1, unit: 'gal' }), 'under the limit')
    settings({ block_storage_problems: false })

    // Restricted chemicals stay at their locations.
    const otherLoc = psql(`select id from public.locations where organization_id = '${ORG}' and id <> '${LOCATION}' limit 1;`).trim()

    if (otherLoc) await fails(container({ chemical_id: bleachId, location_id: otherLoc, area: AREA, size: 1, unit: 'gal' }), /not approved for that location/, 'restricted location')

    // Standing: unlabeled secondary container, expired container, count overdue.
    assert.deepEqual((await standing(bleachId)).problems, ['1 unlabeled secondary container.'])
    await ok(container({ chemical_id: bleachId, location_id: LOCATION, area: AREA, size: 1, unit: 'gal', secondary_container: true, labeled: true, received_on: isoDay(-400), expires_on: isoDay(-2) }, b1), 'label and expire bleach')
    psql(`begin; set local session_replication_role = replica; update public.forge_chemical_containers set last_counted_on = '${isoDay(-400)}' where id = '${b1}'; commit;`)
    assert.deepEqual((await standing(bleachId)).problems, ['1 expired container.', '1 container not counted in 365 days.'])

    // Count, empty and dispose; the history is kept.
    await ok(rpc('forge_chemical_container_count', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_container_id: a1, p_count: 3, p_note: null }), 'count')
    await ok(rpc('forge_chemical_container_count', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_container_id: a1, p_count: 0, p_note: 'used up' }), 'count to zero')
    assert.equal((await ok(rest('forge_chemical_containers', `id=eq.${a1}&select=status`), 'container'))[0].status, 'empty')
    await fails(rpc('forge_chemical_container_count', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_container_id: a1, p_count: 1, p_note: null }), /empty/, 'count an empty container')
    await fails(rpc('forge_chemical_container_dispose', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_container_id: a1, p_note: '' }), /how it was disposed/, 'dispose without note')
    await ok(rpc('forge_chemical_container_dispose', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_container_id: a1, p_note: 'Manifest 123' }), 'dispose')
    const log = await ok(rest('forge_chemical_inventory_log', `container_id=eq.${a1}&select=action,count_before,count_after&order=created_at`), 'log')

    assert.deepEqual(log.map(l => [l.action, l.count_before, l.count_after]), [['added', null, 4], ['counted', 4, 3], ['emptied', 3, 0], ['disposed', 0, 0]])
    assert.deepEqual(await problemsAt(AREA), [])
    await fails(container({ chemical_id: acetoneId, location_id: LOCATION, area: AREA, size: 1, unit: 'gal' }, a1), /disposed/, 'edit a disposed container')
    // A chemical with containers in use can't be discontinued.
    await fails(rpc('forge_chemical_discontinue', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_chemical_id: bleachId, p_note: null }), /containers first/, 'discontinue in use')
    console.log('ok - containers, storage compatibility, flammable limits, blocking, counts and disposal')

    // -----------------------------------------------------------------------
    // Exposure monitoring
    // -----------------------------------------------------------------------
    const exposure = data => rpc('forge_chemical_record_exposure', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_data: data })
    const base = { chemical_id: acetoneId, sample_type: 'personal', personnel_id: person.id, sampled_on: isoDay(-2), limit_type: 'twa', unit: 'ppm', limit_value: 250, duration_minutes: 480 }

    await fails(exposure({ ...base, personnel_id: null }), /person sampled/, 'personal without person')
    await fails(exposure({ ...base, sampled_on: isoDay(2) }), /sample date/, 'future sample')
    await fails(exposure({ ...base, result: 10, limit_value: 0 }), /exposure limit/, 'no limit')
    await fails(exposure({ ...base, result: 10, limit_type: 'x' }), /limit type/, 'bad limit type')
    const low = await ok(exposure({ ...base, result: 100 }), 'low sample')
    const high = await ok(exposure({ ...base, result: 300 }), 'high sample')
    const samples = await ok(rest('forge_chemical_exposures', `id=in.(${low},${high})&select=id,over_limit,action_level`), 'samples')

    assert.deepEqual(Object.fromEntries(samples.map(s => [s.id, [s.over_limit, s.action_level]])), { [low]: [false, false], [high]: [true, true] })
    const capaId = capa(`${TAG} exposure`)

    await ok(rpc('forge_chemical_link_capa', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_exposure_id: high, p_capa_id: capaId }), 'link capa')
    await fails(rpc('forge_chemical_link_capa', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_exposure_id: high, p_capa_id: capaId }), /already has a corrective action/, 'second capa')
    console.log('ok - exposure samples, limits and corrective action link')

    // -----------------------------------------------------------------------
    // Port slice 22c: record link from the exposure's corrective action, and its backfill
    // -----------------------------------------------------------------------
    const links = () => ok(rest('forge_record_links', `source_resource_type=eq.chemical&source_resource_id=eq.${acetoneId}&target_resource_id=eq.${capaId}&select=relationship_type,target_resource_type`), 'links')

    assert.deepEqual(await links(), [{ relationship_type: 'generated_capa', target_resource_type: 'corrective_action' }])
    psql(`begin; set local session_replication_role = replica; delete from public.forge_record_links where source_resource_type = 'chemical' and source_resource_id = '${acetoneId}'; commit;`)
    assert.deepEqual(await links(), [])
    const migration = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261130100000_s22c_chemical_followups.sql'), 'utf8')
    const backfill = migration.slice(migration.indexOf('-- Corrective actions opened before this migration get the same link.'))

    psql(backfill.slice(0, backfill.indexOf(';') + 1))
    assert.deepEqual(await links(), [{ relationship_type: 'generated_capa', target_resource_type: 'corrective_action' }])
    psql(backfill.slice(0, backfill.indexOf(';') + 1))
    assert.equal((await links()).length, 1, 'the backfill runs again without duplicates')
    console.log('ok - corrective action linked back to the chemical, and the backfill')

    // -----------------------------------------------------------------------
    // Port slice 22c: Tier II amounts, thresholds and EHS
    // -----------------------------------------------------------------------
    settings({ require_approval: false, require_sds_for_approval: false })
    await fails(save({ product_name: 'x', density_lb_per_gal: 40 }), /density/, 'density too high')
    await fails(save({ product_name: 'x', ehs_tpq_lb: 100 }), /Mark it an extremely hazardous substance/, 'TPQ without EHS')
    await fails(save({ product_name: 'x', required_course_ids: ['40000000-0000-4000-8000-000000009999'] }), /training courses from this company/, 'foreign course')
    const T2 = `${TAG} T2`
    const year = Number(psql(`select public.forge_chemical_today('${ORG}');`).trim().slice(0, 4)) - 1
    const dayOf = iso => Math.round((Date.parse(iso + 'T00:00:00Z') - Date.parse(`${year}-01-01T00:00:00Z`)) / 86400_000)
    const yearDays = dayOf(`${year + 1}-01-01`)
    const dateLog = (containerId, action, iso) =>
      psql(`begin; set local session_replication_role = replica;
        update public.forge_chemical_inventory_log set created_at = ('${iso} 12:00:00'::timestamp at time zone coalesce((select nullif(timezone, '') from public.organizations where id = '${ORG}'), 'America/Chicago'))
        where container_id = '${containerId}' and action = '${action}'; commit;`)
    const tier2 = async () => Object.fromEntries((await ok(rpc('forge_chemical_tier2', { p_organization_id: ORG, p_location_id: LOCATION, p_year: year }), 'tier2')).map(row => [row.chemical_id, row]))
    const t2container = async (chemicalId, extra, addedOn) => {
      const id = await ok(container({ chemical_id: chemicalId, location_id: LOCATION, area: T2, ...extra }), 'tier2 container')

      dateLog(id, 'added', addedOn)

      return id
    }

    // Caustic soda by weight: 220 x 50 lb from March 1, counted down to 100 on March 11.
    const caustic = await ok(save({ product_name: 'Caustic', physical_state: 'solid', signal_word: 'danger', pictograms: ['corrosive'], hazard_classes: ['skin_corrosion', 'corrosive_to_metal'], corrosive_kind: 'base' }), 'caustic')
    const bags = await t2container(caustic, { container_count: 220, size: 50, unit: 'lb', container_type: 'bag' }, `${year}-03-01`)

    await ok(rpc('forge_chemical_container_count', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_container_id: bags, p_count: 100, p_note: null }), 'count bags')
    dateLog(bags, 'counted', `${year}-03-11`)
    // Sulfuric acid, an EHS (TPQ 1,000 lb), by volume through its specific gravity: 8 x 5 gal x 1.84 x 8.34 = 613.8 lb from June 1.
    const acid = await ok(
      save({ product_name: 'Sulfuric', signal_word: 'danger', pictograms: ['corrosive'], hazard_classes: ['skin_corrosion'], corrosive_kind: 'acid', specific_gravity: 1.84 }, [
        { name: 'Sulfuric acid', cas_number: '7664-93-9', percent_min: 93, percent_max: 98 }
      ]),
      'acid'
    )

    await t2container(acid, { container_count: 8, size: 5, unit: 'gal', storage_type: 'corrosive_cabinet' }, `${year}-06-01`)
    // A hand-marked EHS with a 100 lb TPQ, 90 lb on hand: under its threshold.
    const marked = await ok(save({ product_name: 'Marked', ehs: true, ehs_tpq_lb: 100, physical_state: 'solid' }), 'marked ehs')

    await t2container(marked, { container_count: 1, size: 90, unit: 'lb' }, `${year}-06-01`)
    // A liquid with no density and a gas in cubic feet are left out, with a note.
    const mystery = await ok(save({ product_name: 'Mystery' }), 'mystery')

    await t2container(mystery, { container_count: 2, size: 5, unit: 'gal' }, `${year}-06-01`)
    const gas = await ok(save({ product_name: 'Argon', physical_state: 'gas', signal_word: 'warning', pictograms: ['compressed_gas'], hazard_classes: ['gas_under_pressure'] }), 'argon')

    await t2container(gas, { container_count: 1, size: 300, unit: 'ft3', container_type: 'cylinder', storage_type: 'gas_cage' }, `${year}-06-01`)
    // Added after the reporting year: not in it.
    const late = await ok(save({ product_name: 'Late' }), 'late')

    await t2container(late, { container_count: 1, size: 500, unit: 'lb' }, `${year + 1}-01-02`)

    const rows = await tier2()
    const days = yearDays - dayOf(`${year}-03-01`)

    assert.equal(rows[caustic].days_on_site, days)
    assert.equal(Number(rows[caustic].max_lb), 11000)
    assert.equal(Number(rows[caustic].avg_lb), Math.round(((10 * 11000 + (days - 10) * 5000) / days) * 100) / 100)
    assert.equal(rows[caustic].max_code, '06')
    assert.equal(rows[caustic].avg_code, '05')
    assert.equal(rows[caustic].over_threshold, true)
    assert.equal(Number(rows[caustic].threshold_lb), 10000)
    assert.equal(rows[caustic].ehs, false)
    assert.deepEqual(rows[caustic].hazard_categories, ['Corrosive to metal', 'Skin corrosion or irritation'])
    assert.deepEqual(rows[caustic].storage, [{ area: T2, storage_type: 'shelf', container_type: 'bag' }])

    // Under its TPQ (1,000 lb) but over 500 lb: reportable; 98% of it is the EHS.
    assert.equal(rows[acid].ehs, true)
    assert.deepEqual(rows[acid].ehs_cas, ['7664-93-9'])
    assert.equal(Number(rows[acid].tpq_lb), 1000)
    assert.equal(Number(rows[acid].threshold_lb), 500)
    assert.equal(Number(rows[acid].max_lb), 613.82)
    assert.equal(Number(rows[acid].ehs_max_lb), 601.55)
    assert.equal(rows[acid].max_code, '03')
    assert.equal(rows[acid].over_threshold, true)
    assert.equal(rows[acid].days_on_site, yearDays - dayOf(`${year}-06-01`))

    assert.equal(rows[marked].ehs, true)
    assert.equal(Number(rows[marked].threshold_lb), 100)
    assert.equal(rows[marked].over_threshold, false)
    assert.equal(rows[marked].max_code, '01')

    assert.equal(Number(rows[mystery].max_lb), 0)
    assert.deepEqual(rows[mystery].skipped, ['Containers measured by volume are not counted: enter the density or specific gravity.'])
    assert.deepEqual(rows[gas].skipped, ['Gas measured in cubic feet is not counted; record the cylinders by weight.'])
    assert.deepEqual(rows[gas].hazard_categories, ['Gas under pressure (compressed gas)'])
    assert.equal(rows[late], undefined, 'a container added after the year is not in it')
    // 10 more lb of the marked EHS reach its 100 lb TPQ.
    await t2container(marked, { container_count: 1, size: 10, unit: 'lb' }, `${year}-07-01`)
    assert.equal((await tier2())[marked].over_threshold, true)
    console.log('ok - Tier II: daily amounts from the history, range codes, thresholds, EHS by CAS and by hand, skipped units')

    // -----------------------------------------------------------------------
    // Port slice 22c: training gaps in standing and the HazCom course
    // -----------------------------------------------------------------------
    const course = psql(`insert into public.forge_training_courses (organization_id, title, is_active) values ('${ORG}', '${TAG} Corrosives', true) returning id;`).trim().split(/\s+/)[0]
    const hazcom = psql(`insert into public.forge_training_courses (organization_id, title, is_active) values ('${ORG}', '${TAG} HazCom', true) returning id;`).trim().split(/\s+/)[0]
    const locationName = psql(`select name from public.locations where id = '${LOCATION}';`).trim()
    const lacking = courseId =>
      Number(
        psql(`select count(*) from public.forge_personnel p where p.organization_id = '${ORG}' and p.location_id = '${LOCATION}' and p.employment_status = 'active' and p.archived_at is null
          and not exists (select 1 from public.forge_training_completions tc where tc.personnel_id = p.id and tc.course_id = '${courseId}' and tc.result in ('passed','completed')
            and tc.approval_status = 'approved' and tc.archived_at is null and (tc.expires_at is null or tc.expires_at >= current_date));`).trim()
      )
    const line = n => `${n} ${n === 1 ? 'person' : 'people'} at ${locationName} ${n === 1 ? 'lacks' : 'lack'} ${TAG} Corrosives.`

    const trained = await ok(save({ product_name: 'Trained', required_course_ids: [course] }), 'trained chemical')

    assert.deepEqual((await chemical(trained)).required_course_ids, [course])
    await ok(addSds(trained, { revision_date: '2025-01-01', url: 'https://example.com/t.pdf' }), 'trained sds')
    // Not in use anywhere: nobody needs the course yet.
    assert.deepEqual((await standing(trained)).problems, [])
    await ok(container({ chemical_id: trained, location_id: LOCATION, area: `${TAG} Training`, size: 1, unit: 'gal' }), 'trained container')
    const before = lacking(course)

    assert.ok(before >= 1)
    assert.deepEqual((await standing(trained)).problems, [line(before)])
    const gapsFor = async (args = {}) =>
      (await ok(rpc('forge_chemical_training_gaps', { p_organization_id: ORG, p_chemical_id: args.chemical ?? null, p_location_id: args.location ?? null }), 'gaps')).filter(
        gap => gap.personnel_id === person.id
      )

    assert.deepEqual((await gapsFor({ chemical: trained })).map(gap => [gap.course_id, gap.stage, gap.hazcom, gap.chemical_ids]), [[course, 'missing', false, [trained]]])
    // An expired completion is "expired"; a current one closes the gap.
    psql(`begin; set local session_replication_role = replica;
      insert into public.forge_training_completions (organization_id, course_id, personnel_id, completed_at, result, approval_status, expires_at)
      values ('${ORG}', '${course}', '${person.id}', now() - interval '400 days', 'completed', 'approved', current_date - 30); commit;`)
    assert.deepEqual((await gapsFor({ chemical: trained })).map(gap => gap.stage), ['expired'])
    psql(`begin; set local session_replication_role = replica;
      insert into public.forge_training_completions (organization_id, course_id, personnel_id, completed_at, result, approval_status, expires_at)
      values ('${ORG}', '${course}', '${person.id}', now(), 'completed', 'approved', current_date + 300); commit;`)
    assert.deepEqual(await gapsFor({ chemical: trained }), [])
    assert.deepEqual((await standing(trained)).problems, before - 1 ? [line(before - 1)] : [])
    // The HazCom course: everyone at a location with any chemical in use; not part of one chemical's standing.
    psql(`update public.forge_chemical_settings set hazcom_course_id = '${hazcom}' where organization_id = '${ORG}';`)
    const hazGaps = await gapsFor({ location: LOCATION })

    assert.deepEqual(hazGaps.map(gap => [gap.course_id, gap.hazcom]), [[hazcom, true]])
    assert.ok(hazGaps[0].chemical_ids.includes(trained) && hazGaps[0].chemical_ids.includes(caustic))
    assert.deepEqual((await standing(trained)).problems, before - 1 ? [line(before - 1)] : [])
    psql(`update public.forge_chemical_settings set hazcom_course_id = null where organization_id = '${ORG}';`)
    settings({ require_approval: true, require_sds_for_approval: true })
    console.log('ok - training gaps: required courses in standing, expired and current completions, the HazCom course')

    // -----------------------------------------------------------------------
    // Guards: workflow only, append-only, one company
    // -----------------------------------------------------------------------
    await fails(patch('forge_chemicals', `id=eq.${acetoneId}`, { status: 'approved', product_name: 'x' }), /workflow/, 'direct chemical edit')
    await fails(post('forge_chemicals', { organization_id: ORG, chemical_number: 'CH-9999', product_name: 'x' }), /workflow/, 'direct chemical insert')
    await fails(patch('forge_chemical_containers', `id=eq.${b1}`, { container_count: 99 }), /workflow/, 'direct container edit')
    const runGuarded = sql => execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input: `begin; select set_config('forge.chemical_workflow', 'on', true); ${sql}; commit;`, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
    const guardError = sql => {
      try {
        runGuarded(sql)

        return 'ok'
      } catch (error) {
        return String(error.stderr || error.message)
      }
    }

    assert.match(guardError(`delete from public.forge_chemical_sds where id = '${sds1}'`), /kept and can't be deleted/)
    assert.match(guardError(`update public.forge_chemical_sds set revision_date = '2020-01-01' where id = '${sds1}'`), /Add a new revision/)
    assert.match(guardError(`update public.forge_chemical_sds set is_current = true where id = '${sds1}'`), /Add a new revision/)
    assert.match(guardError(`update public.forge_chemical_exposures set result = 1 where id = '${high}'`), /can't be changed/)
    assert.match(guardError(`update public.forge_chemical_exposures set capa_id = null where id = '${high}'`), /can't be changed/)
    assert.match(guardError(`update public.forge_chemical_inventory_log set note = 'x' where container_id = '${a1}'`), /history can't be changed/)
    assert.match(guardError(`insert into public.forge_chemical_containers (organization_id, chemical_id, location_id, area, size, unit) values ('${OTHER_ORG}', '${acetoneId}', '${OTHER_LOCATION}', 'x', 1, 'gal')`), /same company/)
    assert.match(guardError(`insert into public.forge_chemical_components (organization_id, chemical_id, name, cas_number) values ('${ORG}', '${acetoneId}', 'x', '1-23-4')`), /check constraint/)
    console.log('ok - guards: workflow only, append-only history, one company, CAS check')

    // -----------------------------------------------------------------------
    // No direct access for signed-in users
    // -----------------------------------------------------------------------
    for (const table of ['forge_chemicals', 'forge_chemical_sds', 'forge_chemical_containers', 'forge_chemical_exposures', 'forge_chemical_settings', 'forge_chemical_inventory_log']) {
      const r = await rest(table, 'select=id&limit=1', { token: user.access_token })

      assert.ok(r.status >= 400 || (Array.isArray(r.data) && r.data.length === 0), table + ' is closed to signed-in users')
    }
    await fails(rpc('forge_chemical_review', { p_organization_id: ORG, p_actor_user_id: USER, p_chemical_id: etherId, p_decision: 'approve', p_note: null, p_conditions: null, p_allowed_location_ids: [] }, { token: user.access_token }), /permission denied|not find/, 'rpc as user')
    console.log('ok - no direct access for signed-in users')

    // -----------------------------------------------------------------------
    // Permissions, grants and menu
    // -----------------------------------------------------------------------
    const permissions = await ok(rest('forge_permission_registry', 'feature_key=eq.chemical_safety&select=id,permission_key'), 'permissions')

    assert.deepEqual(permissions.map(row => row.permission_key).sort(), ['chemicals.approve', 'chemicals.inventory', 'chemicals.manage', 'chemicals.request', 'chemicals.view'])
    const roles = await ok(rest('forge_tenant_roles', 'select=id,role_key'), 'roles')
    const grants = await ok(rest('forge_tenant_role_permissions', `select=role_id,permission_id,scope&permission_id=in.(${permissions.map(row => row.id).join(',')})`), 'grants')
    const grantsFor = roleKey => {
      const role = roles.find(row => row.role_key === roleKey)

      return Object.fromEntries((role ? grants.filter(row => row.role_id === role.id) : []).map(row => [permissions.find(p => p.id === row.permission_id).permission_key, row.scope]))
    }

    assert.equal(grantsFor('company-administrator')['chemicals.manage'], 'organization')
    assert.equal(grantsFor('location-administrator')['chemicals.approve'], 'location')
    assert.equal(grantsFor('location-administrator')['chemicals.manage'], undefined)
    assert.equal(grantsFor('supervisor')['chemicals.inventory'], 'location')
    assert.equal(grantsFor('supervisor')['chemicals.approve'], undefined)
    assert.deepEqual(grantsFor('employee'), { 'chemicals.view': 'location', 'chemicals.request': 'location' })
    assert.deepEqual(grantsFor('read-only'), { 'chemicals.view': 'organization' })
    const menu = await ok(rest('forge_experience_elements', 'element_key=eq.nav.chemicals&select=route,category'), 'menu')

    assert.deepEqual(menu, [{ route: '/chemicals', category: 'Compliance Programs' }])
    const bucket = psql(`select public from storage.buckets where id = 'forge-chemical-sds';`).trim()

    assert.equal(bucket, 'f')
    console.log('ok - permissions, grants, menu and SDS bucket')
  } finally {
    psql(
      `begin; set local session_replication_role = replica;
       create temp table s22_chem on commit drop as select id from public.forge_chemicals where organization_id = '${ORG}' and product_name like '${TAG}%';
       delete from public.forge_chemical_activity where chemical_id in (select id from s22_chem);
       delete from public.forge_chemical_exposures where chemical_id in (select id from s22_chem);
       delete from public.forge_chemical_inventory_log where chemical_id in (select id from s22_chem);
       delete from public.forge_chemical_containers where chemical_id in (select id from s22_chem);
       delete from public.forge_chemical_sds where chemical_id in (select id from s22_chem);
       delete from public.forge_chemical_components where chemical_id in (select id from s22_chem);
       delete from public.forge_chemical_notice_log where subject_id in (select id from s22_chem);
       delete from public.forge_chemicals where id in (select id from s22_chem);
       delete from public.forge_record_links where source_resource_type = 'chemical' and source_resource_id in (select id from s22_chem);
       delete from public.forge_corrective_actions where organization_id = '${ORG}' and action_number like '${TAG}%';
       delete from public.forge_training_completions where course_id in (select id from public.forge_training_courses where organization_id = '${ORG}' and title like '${TAG}%');
       delete from public.forge_training_courses where organization_id = '${ORG}' and title like '${TAG}%';
       delete from public.forge_chemical_settings where organization_id = '${ORG}';
       ${savedSettings ? `insert into public.forge_chemical_settings select * from json_populate_record(null::public.forge_chemical_settings, '${savedSettings.replace(/'/g, "''")}'::json);` : ''}
       delete from public.forge_personnel where organization_id = '${ORG}' and last_name = '${TAG}';
       commit;`
    )
  }

  console.log('\nport-s22 chemical safety database checks passed')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
