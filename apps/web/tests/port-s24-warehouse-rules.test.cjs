/**
 * Port slice 24 (Warehouse Safety): unit tests for src/lib/forgeWarehouseRules.ts (mirrors of the SQL rules).
 * Run: node --experimental-strip-types --test apps/web/tests/port-s24-warehouse-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeWarehouseRules.ts'))

test('damage grades from measurements (SEMA uprights, L/180 beams)', () => {
  assert.equal(rules.damageGrade('upright_front', 5), 'green')
  assert.equal(rules.damageGrade('upright_front', 5.1), 'amber')
  assert.equal(rules.damageGrade('upright_front', 10), 'amber')
  assert.equal(rules.damageGrade('upright_front', 10.5), 'red')
  assert.equal(rules.damageGrade('upright_side', 3), 'green')
  assert.equal(rules.damageGrade('upright_side', 6), 'amber')
  assert.equal(rules.damageGrade('upright_side', 7), 'red')
  assert.equal(rules.damageGrade('beam_loaded', 15, 2700), 'green')
  assert.equal(rules.damageGrade('beam_loaded', 15.1, 2700), 'red')
  assert.equal(rules.damageGrade('beam_residual', 3, 2700), 'green')
  assert.equal(rules.damageGrade('beam_residual', 3.1, 2700), 'amber')
  assert.equal(rules.damageGrade('beam_loaded', 5, null), null, 'no span, no grade')
  assert.equal(rules.damageGrade('none', 5), null)
})

test('a measurement sets the grade and the inspector can only make it worse', () => {
  assert.equal(rules.effectiveSeverity('amber', 'upright_front', 12), 'red')
  assert.equal(rules.effectiveSeverity('green', 'upright_side', 4), 'amber')
  assert.equal(rules.effectiveSeverity('red', 'upright_front', 2), 'red')
  assert.equal(rules.effectiveSeverity(null, 'upright_front', 2), 'green')
  assert.equal(rules.effectiveSeverity('amber', 'none'), 'amber')
  assert.deepEqual(rules.damageProblems({ measurement_kind: 'beam_loaded', measurement_mm: 4, description: ' ' }), [
    'Give the beam span in mm to grade its deflection.',
    'Grade the damage green, amber or red.',
    'Describe the damage.'
  ])
  assert.deepEqual(rules.damageProblems({ measurement_kind: 'upright_front', measurement_mm: 7, description: 'Bent' }), [])
  assert.equal(rules.repairDueOn('red', '2026-11-26'), '2026-11-26')
  assert.equal(rules.repairDueOn('amber', '2026-11-26'), '2026-12-24')
  assert.equal(rules.repairDueOn('green', '2026-11-26'), null)
})

test('zone problems match the database wording', () => {
  const zone = {
    zone_type: 'racking',
    traffic: 'two_way',
    aisle_width_in: 100,
    widest_vehicle_in: 48,
    pedestrian_separation: 'none',
    speed_limit_mph: null,
    mirrors_at_intersections: false,
    max_stack_height_in: 300,
    sprinkler_type: 'esfr',
    sprinkler_deflector_in: 320
  }

  assert.deepEqual(rules.zoneProblems(zone).map(item => item.message), [
    'Aisle is 100 in wide; two-way traffic with a 48 in vehicle needs 132 in.',
    'Vehicles share this zone with people but there are no marked walkways or barriers.',
    'No speed limit is set for vehicle traffic.',
    'Two-way traffic without mirrors at intersections.',
    'Storage up to 300 in leaves 20 in below the sprinklers; at least 36 in is needed.'
  ])
  assert.deepEqual(rules.zoneProblems({ ...zone, traffic: 'one_way', aisle_width_in: 84, pedestrian_separation: 'barrier', speed_limit_mph: 5, sprinkler_type: 'standard', sprinkler_deflector_in: 318 }), [])
  assert.deepEqual(rules.zoneProblems({ zone_type: 'mezzanine', traffic: 'none', pedestrian_separation: 'none', sprinkler_type: 'none' }).map(item => item.code), ['load_rating'])
  assert.equal(rules.aisleNeeded('one_way', 48), 84)
  assert.equal(rules.aisleNeeded('none', 48), null)
})

test('rack set-up problems, loads and status', () => {
  assert.deepEqual(rules.rackSetupProblems({ rack_type: 'selective', flue_space_in: 2, top_of_storage_in: 300 }, { sprinkler_type: 'standard', sprinkler_deflector_in: 310 }), [
    'No load capacity plaque posted.',
    'Uprights are not anchored to the floor.',
    'Beam capacity is not recorded.',
    'Flue space is under 3 in.',
    'Top of storage is 10 in below the sprinklers; at least 18 in is needed.'
  ])
  assert.deepEqual(rules.rackSetupProblems({ rack_type: 'cantilever', load_plaque_posted: true }), [])
  assert.deepEqual(rules.loadFits({ beam_capacity_lb: 4000, bay_capacity_lb: 10000 }, 4500, 12000), ['4500 lb on one level is over the beam capacity of 4000 lb.', '12000 lb in the bay is over its capacity of 10000 lb.'])
  assert.equal(rules.rackStatusFromDamage({ status: 'in_service', damage: [{ severity: 'amber', status: 'open' }, { severity: 'red', status: 'repaired' }] }), 'restricted')
  assert.equal(rules.rackStatusFromDamage({ status: 'restricted', damage: [{ severity: 'red', status: 'open' }] }), 'out_of_service')
  assert.equal(rules.rackStatusFromDamage({ status: 'out_of_service', damage: [{ severity: 'green', status: 'accepted' }] }), 'in_service')
  assert.equal(rules.rackStatusFromDamage({ status: 'removed', damage: [{ severity: 'red', status: 'open' }] }), 'removed')
})

test('dock checks', () => {
  const dock = { leveler_type: 'hydraulic', plate_capacity_lb: 20000, restraint: 'vehicle_restraint', has_lights: true }

  assert.deepEqual(rules.dockChecklistFor(dock, true).map(item => item.key), ['restraint', 'trailer_floor', 'plate_secured', 'leveler_ok', 'lights', 'area_clear'])
  assert.deepEqual(rules.dockChecklistFor({ ...dock, leveler_type: 'none', has_lights: false }, false).map(item => item.key), ['restraint', 'trailer_floor', 'trailer_jack', 'area_clear'])

  const unsafe = rules.evaluateDockCheck(dock, {
    tractorAttached: false,
    heaviestLoadLb: 22000,
    answers: { restraint: 'yes', trailer_floor: 'yes', trailer_jack: 'no', plate_secured: 'yes', leveler_ok: 'yes', lights: 'yes', area_clear: 'yes' }
  })

  assert.equal(unsafe.result, 'unsafe')
  assert.deepEqual(unsafe.problems, ['An uncoupled trailer has no jack or stand under its nose.', 'The truck and load (22000 lb) exceed the dock plate rating (20000 lb).'])
  const safe = rules.evaluateDockCheck(dock, { tractorAttached: true, answers: { restraint: 'yes', trailer_floor: 'yes', plate_secured: 'yes', leveler_ok: 'yes', lights: 'na', area_clear: 'yes' } })

  assert.equal(safe.result, 'safe')
  assert.deepEqual(safe.missing, [])
  const chocks = rules.evaluateDockCheck({ ...dock, restraint: 'wheel_chocks' }, { tractorAttached: true, answers: { restraint: 'na' } })

  assert.equal(chocks.problems[0], "The trailer wheels aren't chocked.")
  assert.ok(chocks.missing.includes('Trailer floor sound (no holes, rot or soft spots)'))
})

test('settings, due dates and trends', () => {
  assert.deepEqual(rules.warehouseSettingsProblems(rules.DEFAULT_WAREHOUSE_SETTINGS), [])
  assert.equal(rules.warehouseSettingsProblems({ ...rules.DEFAULT_WAREHOUSE_SETTINGS, internal_rack_days: 3, esfr_clearance_in: 12 }).length, 2)
  assert.deepEqual(rules.rackDueDates({ last_internal_on: '2026-11-01', created_at: '2026-01-05T10:00:00Z' }), { internalDueOn: '2026-12-01', expertDueOn: '2027-01-05' })
  assert.equal(rules.dueState('2026-12-01', '2026-11-26', 14), 'due_soon')
  assert.equal(rules.dueState('2026-11-25', '2026-11-26', 14), 'overdue')
  assert.equal(rules.dueState('2027-01-05', '2026-11-26', 14), 'ok')
  assert.deepEqual(rules.lastMonths('2026-02-10', 3), ['2025-12', '2026-01', '2026-02'])
  assert.deepEqual(rules.damageByMonth([{ reported_on: '2026-01-04', severity: 'red' }, { reported_on: '2026-01-20', severity: 'amber' }], ['2025-12', '2026-01']), [
    { month: '2025-12', green: 0, amber: 0, red: 0 },
    { month: '2026-01', green: 0, amber: 1, red: 1 }
  ])
  assert.equal(rules.WAREHOUSE_RACK_CHECKLIST.length, 10)
})

test('app helpers: urgency order, unsafe trailers left at the dock, numbers from text', () => {
  const today = '2026-06-15'

  assert.equal(rules.damageUrgency({ severity: 'red', offloaded_at: null }, today), 0)
  assert.equal(rules.damageUrgency({ severity: 'red', offloaded_at: '2026-06-14T00:00:00Z' }, today), 1)
  assert.equal(rules.damageUrgency({ severity: 'amber', repair_due_on: '2026-06-14' }, today), 2)
  assert.equal(rules.damageUrgency({ severity: 'amber', repair_due_on: '2026-06-15' }, today), 3)
  const now = new Date('2026-06-15T12:00:00Z')

  assert.equal(rules.unsafeDockOverdue({ result: 'unsafe', released_at: null, checked_at: '2026-06-15T09:59:00Z' }, now), true)
  assert.equal(rules.unsafeDockOverdue({ result: 'unsafe', released_at: null, checked_at: '2026-06-15T10:30:00Z' }, now), false)
  assert.equal(rules.unsafeDockOverdue({ result: 'unsafe', released_at: '2026-06-15T11:00:00Z', checked_at: '2026-06-15T08:00:00Z' }, now), false)
  assert.equal(rules.unsafeDockOverdue({ result: 'safe', released_at: null, checked_at: '2026-06-15T08:00:00Z' }, now), false)
  assert.equal(rules.numberOrNull(''), null)
  assert.equal(rules.numberOrNull(' 12.5 '), 12.5)
  assert.equal(rules.numberOrNull('x'), null)
  assert.equal(rules.isUuid('20000000-0000-4000-8000-000000000100'), true)
  assert.equal(rules.isUuid('nope'), false)
  assert.equal(rules.todayIn('UTC', new Date('2026-06-15T23:30:00Z')), '2026-06-15')
  assert.equal(rules.formatDate('2026-06-05'), 'June 5, 2026')
})

test('collisions (24d): repeat impacts in 90 days, counts by key and the red/amber share', () => {
  const rows = [
    { rack_id: 'A', reported_on: '2026-11-27', severity: 'red' },
    { rack_id: 'A', reported_on: '2026-08-30', severity: 'green' },
    { rack_id: 'B', reported_on: '2026-11-01', severity: 'amber' },
    { rack_id: 'B', reported_on: '2026-08-29', severity: 'amber' },
    { rack_id: 'C', reported_on: '2026-10-01', severity: 'green' },
    { rack_id: 'C', reported_on: '2026-10-02', severity: 'green' },
    { rack_id: 'C', reported_on: '2026-10-03', severity: 'green' },
    { rack_id: 'D', reported_on: '2026-11-28', severity: 'red' },
    { rack_id: 'D', reported_on: '2026-11-20', severity: 'red' }
  ]

  // The window is the 90 days ending today: 2026-08-30 is the first day in it, 2026-08-29 is out; a future date is out.
  assert.deepEqual(
    rules.repeatImpactRacks(rows, '2026-11-27').map(row => [row.rack_id, row.count, row.first_on, row.last_on]),
    [
      ['C', 3, '2026-10-01', '2026-10-03'],
      ['A', 2, '2026-08-30', '2026-11-27']
    ]
  )
  assert.deepEqual(rules.repeatImpactRacks(rows, '2026-11-27', 30).map(row => row.rack_id), [], 'a shorter window')
  assert.deepEqual(rules.repeatImpactRacks(rows, '2026-11-28').map(row => row.rack_id), ['C', 'D'], 'A drops out a day later, D comes in')
  assert.equal(rules.REPEAT_IMPACT_COUNT, 2)
  assert.equal(rules.REPEAT_IMPACT_DAYS, 90)

  assert.deepEqual(rules.countBy(rows, row => row.rack_id).slice(0, 2), [
    { key: 'C', count: 3 },
    { key: 'A', count: 2 }
  ])
  assert.deepEqual(rules.countBy([{ z: null }, { z: 'x' }, { z: null }], row => row.z), [
    { key: '', count: 2 },
    { key: 'x', count: 1 }
  ])
  assert.deepEqual(rules.severeShare(rows), { total: 9, red: 3, amber: 2, percent: 56 })
  assert.deepEqual(rules.severeShare([]), { total: 0, red: 0, amber: 0, percent: 0 })
  assert.deepEqual(rules.DAMAGE_CAUSES, ['forklift_impact', 'other_vehicle', 'product_handling', 'unknown'])
})
