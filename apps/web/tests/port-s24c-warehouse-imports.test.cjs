/**
 * Port slice 24c (Warehouse Safety): unit tests for the rack and dock import rules in src/lib/forgeImportRules.ts.
 * Run: node --experimental-strip-types --test apps/web/tests/port-s24c-warehouse-imports.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeImportRules.ts'))

test('rack and dock types are wired: labels, warehouse.manage, tables, default location, templates', () => {
  for (const type of ['warehouse_racks', 'warehouse_docks']) {
    assert.ok(rules.IMPORT_TYPES.includes(type))
    assert.ok(rules.IMPORT_TYPE_LABELS[type])
    assert.equal(rules.IMPORT_TYPE_PERMISSION[type], 'warehouse.manage')
    assert.ok(rules.DEFAULT_LOCATION_TYPES.includes(type))
  }

  assert.equal(rules.IMPORT_TARGET_TABLE.warehouse_racks, 'forge_warehouse_racks')
  assert.equal(rules.IMPORT_TARGET_TABLE.warehouse_docks, 'forge_warehouse_docks')
  assert.deepEqual(rules.importTemplateHeaders('warehouse_docks').slice(0, 3), ['Door number', 'Location', 'Zone'])
  assert.ok(rules.importTemplateHeaders('warehouse_racks').includes('Beam capacity (lb)'))
})

test('the rack CSV export headers map back onto the rack fields', () => {
  const headers = ['Rack number', 'Label', 'Location', 'Zone', 'Type', 'Status', 'Beam capacity (lb)', 'Bay capacity (lb)', 'Plaque posted', 'Anchored', 'Last internal', 'Internal due', 'Last expert']
  const { mapping, missing } = rules.mapImportHeaders('warehouse_racks', headers)

  assert.equal(mapping['Rack number'], 'rack_number')
  assert.equal(mapping.Label, 'label')
  assert.equal(mapping.Location, 'location')
  assert.equal(mapping.Zone, 'zone')
  assert.equal(mapping.Type, 'rack_type')
  assert.equal(mapping['Beam capacity (lb)'], 'beam_capacity_lb')
  assert.equal(mapping['Bay capacity (lb)'], 'bay_capacity_lb')
  assert.equal(mapping['Plaque posted'], 'load_plaque_posted')
  assert.equal(mapping.Anchored, 'anchored')
  assert.equal(mapping['Last internal'], 'last_internal_on')
  assert.equal(mapping['Last expert'], 'last_expert_on')
  assert.equal(mapping.Status, null, 'a rack status follows its damage; it is not imported')
  assert.equal(mapping['Internal due'], null)
  assert.deepEqual(missing, [])

  const docks = rules.mapImportHeaders('warehouse_docks', ['Dock door', 'Site', 'Leveler', 'Rated capacity', 'Restraint', 'Lights', 'Driver signal'])

  assert.deepEqual(docks.mapping, {
    'Dock door': 'door_number',
    Site: 'location',
    Leveler: 'leveler_type',
    'Rated capacity': 'plate_capacity_lb',
    Restraint: 'restraint',
    Lights: 'has_lights',
    'Driver signal': 'has_signal_light'
  })
  assert.deepEqual(rules.mappingProblems('warehouse_docks', { Site: 'location' }), ['Map a column to Door number.'])
})

test('rack rows: export labels as options, yes/no, numbers, ranges and the bay/beam rule', () => {
  const headers = ['Label', 'Type', 'Beam capacity (lb)', 'Bay capacity (lb)', 'Bays', 'Levels', 'Plaque posted', 'Anchored', 'Flue space (in)']
  const { mapping } = rules.mapImportHeaders('warehouse_racks', headers)
  const ok = rules.mapImportRow('warehouse_racks', headers, ['Aisle 4', 'Selective pallet rack', '4,000', '12000', '10', '4', 'Yes', 'no', '6'], mapping, 2)

  assert.deepEqual(ok.problems, [])
  assert.equal(ok.mapped.rack_type, 'selective')
  assert.equal(ok.mapped.beam_capacity_lb, 4000)
  assert.equal(ok.mapped.load_plaque_posted, true)
  assert.equal(ok.mapped.anchored, false)

  assert.equal(rules.mapImportRow('warehouse_racks', headers, ['A', 'Drive-in / drive-through'], mapping, 3).mapped.rack_type, 'drive_in')
  assert.equal(rules.mapImportRow('warehouse_racks', headers, ['A', 'push back'], mapping, 3).mapped.rack_type, 'push_back')
  assert.match(rules.mapImportRow('warehouse_racks', headers, ['A', 'Shelving'], mapping, 3).problems[0], /Rack type "Shelving" isn't one of/)

  const bad = rules.mapImportRow('warehouse_racks', headers, ['A', '', '5000', '4000', '2.5', '60', 'maybe', '', '50'], mapping, 4)

  assert.ok(bad.problems.includes('Bays must be a whole number.'))
  assert.ok(bad.problems.includes('Levels must be from 1 to 50.'))
  assert.ok(bad.problems.includes('Flue space must be from 0 to 48.'))
  assert.ok(bad.problems.some(problem => /Plaque posted "maybe" should be yes or no/.test(problem)))

  const noLabel = rules.mapImportRow('warehouse_racks', headers, ['', 'other'], mapping, 5)

  assert.deepEqual(noLabel.problems, ['Label is required.'])
})

test('dock rows: leveler and restraint spellings, status, and the plate capacity', () => {
  const headers = ['Door', 'Leveler type', 'Plate capacity (lb)', 'Restraint', 'Status']
  const { mapping } = rules.mapImportHeaders('warehouse_docks', headers)
  const row = rules.mapImportRow('warehouse_docks', headers, ['D-01', 'Hydraulic leveler', '30000', 'Wheel chocks', 'Out of service'], mapping, 2)

  assert.deepEqual(row.problems, [])
  assert.deepEqual(
    { leveler: row.mapped.leveler_type, restraint: row.mapped.restraint, status: row.mapped.status },
    { leveler: 'hydraulic', restraint: 'wheel_chocks', status: 'out_of_service' }
  )
  assert.equal(rules.mapImportRow('warehouse_docks', headers, ['D-02', 'Portable dock plate or board', '20000', 'both'], mapping, 3).mapped.leveler_type, 'portable_plate')
  assert.equal(rules.mapImportRow('warehouse_docks', headers, ['D-03', 'air', '1', 'Vehicle restraint'], mapping, 3).mapped.restraint, 'vehicle_restraint')
  assert.ok(rules.mapImportRow('warehouse_docks', headers, ['D-04', 'none', '250000'], mapping, 3).problems.includes('Plate capacity must be from 1 to 200,000 lb.'))
})

test('record problems: capacity rules on the record as it will be, future inspection dates on new racks', () => {
  const today = '2026-11-27'

  assert.deepEqual(rules.warehouseRecordProblems('warehouse_racks', { label: 'A', beam_capacity_lb: 5000 }, { beam_capacity_lb: 3000, bay_capacity_lb: 4000 }, today), [
    "The bay capacity can't be less than one beam level's capacity."
  ])
  assert.deepEqual(rules.warehouseRecordProblems('warehouse_racks', { label: 'A', bay_capacity_lb: 9000 }, { beam_capacity_lb: 3000, bay_capacity_lb: 4000 }, today), [])
  assert.deepEqual(rules.warehouseRecordProblems('warehouse_racks', { label: 'A', last_internal_on: '2026-11-28' }, null, today), ["Last internal can't be in the future."])
  assert.deepEqual(rules.warehouseRecordProblems('warehouse_racks', { label: 'A', last_internal_on: '2026-11-28' }, { id: 'x' }, today), [], 'an existing rack ignores the dates')

  assert.equal(rules.warehouseRecordProblems('warehouse_docks', { door_number: 'D1' }, null, today).length, 1, 'a new door defaults to a hydraulic leveler, which needs its capacity')
  assert.deepEqual(rules.warehouseRecordProblems('warehouse_docks', { door_number: 'D1', leveler_type: 'none' }, null, today), [])
  assert.deepEqual(rules.warehouseRecordProblems('warehouse_docks', { door_number: 'D1' }, { leveler_type: 'hydraulic', plate_capacity_lb: 30000 }, today), [], 'the existing capacity counts')
  assert.equal(rules.warehouseRecordProblems('warehouse_docks', { leveler_type: 'mechanical' }, { leveler_type: 'none', plate_capacity_lb: null }, today).length, 1)
})

test('match keys: rack number company-wide, label and door per location; in-file repeats; labels; update keys', () => {
  assert.deepEqual(rules.importMatchKeys('warehouse_racks', { rack_number: 'rk-0007', label: 'Aisle 4 ', location_id: 'L1' }), ['rack:rk-0007', 'label:aisle 4@L1'])
  assert.deepEqual(rules.importMatchKeys('warehouse_racks', { label: 'Aisle 4' }), [], 'no location, no label key')
  assert.deepEqual(rules.importMatchKeys('warehouse_docks', { door_number: 'D-1', location_id: 'L1' }), ['door:d-1@L1'])

  const repeats = rules.inFileDuplicates('warehouse_docks', [
    { rowNumber: 2, mapped: { door_number: 'D-1', location_id: 'L1' } },
    { rowNumber: 3, mapped: { door_number: 'd-1', location_id: 'L1' } },
    { rowNumber: 4, mapped: { door_number: 'D-1', location_id: 'L2' } }
  ])

  assert.deepEqual([...repeats.entries()], [[3, 'Repeats row 2 of the file.']])
  assert.equal(rules.importRowLabel('warehouse_docks', { door_number: '7', location: 'Plant 1' }, 2), 'Door 7 · Plant 1')
  assert.equal(rules.importRowLabel('warehouse_racks', { label: 'Aisle 4' }, 2), 'Aisle 4')
  assert.ok(!rules.RACK_UPDATE_KEYS.includes('last_internal_on'), 'inspection dates only move forward, so an update leaves them')
  assert.ok(rules.RACK_UPDATE_KEYS.includes('zone_id') && rules.DOCK_UPDATE_KEYS.includes('door_number'))
  assert.equal(rules.plannedOperation(true, 'update', 'warehouse_racks'), 'update')
  assert.equal(rules.plannedOperation(true, 'skip', 'warehouse_docks'), 'skip')
})
