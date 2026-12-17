/**
 * Port slice 32b (Labels & Printing: printers and bridges): unit tests for src/lib/forgePrintingRules.ts.
 * Run: node --experimental-strip-types --test apps/web/tests/port-s32-printers-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgePrintingRules.ts'))

test('pairing codes: 1.0 format, six digits, typed codes normalized', () => {
  assert.equal(rules.pairingCode(Uint8Array.from([0, 0, 0, 7])), 'FPB-000-007')
  assert.equal(rules.pairingCode(Uint8Array.from([255, 255, 255, 255])), 'FPB-967-295')
  for (let i = 0; i < 50; i += 1) assert.ok(rules.isPairingCode(rules.pairingCode(require('crypto').randomBytes(4))))
  assert.equal(rules.normalizePairingCode(' fpb-123-456 '), 'FPB-123-456')
  assert.ok(rules.isPairingCode('fpb-123-456'))
  assert.ok(!rules.isPairingCode('FPB-12-3456'))
  assert.ok(!rules.isPairingCode(null))
})

test('bridge status reports: unknown refused, success repeated acknowledged, nothing after the end', () => {
  assert.deepEqual(rules.bridgeStatusChange('DELIVERING', 'printing'), { action: 'update', status: 'PRINTING' })
  assert.deepEqual(rules.bridgeStatusChange('DELIVERING', 'COMPLETED'), { action: 'update', status: 'COMPLETED' })
  assert.equal(rules.bridgeStatusChange('DELIVERING', 'QUEUED').action, 'reject')
  assert.equal(rules.bridgeStatusChange('DELIVERING', 'nope').action, 'reject')
  assert.deepEqual(rules.bridgeStatusChange('COMPLETED', 'SENT_TO_PRINTER'), { action: 'acknowledge' })
  assert.equal(rules.bridgeStatusChange('COMPLETED', 'FAILED').action, 'reject')
  assert.equal(rules.bridgeStatusChange('CANCELLED', 'COMPLETED').action, 'reject')
  assert.ok(rules.canCancel('QUEUED') && rules.canCancel('PRINTING') && !rules.canCancel('FAILED'))
  for (const status of rules.JOB_STATUSES) assert.ok(rules.STATUS_LABELS[status], status)
})

test('bridge online: heard from in two minutes, on, and paired', () => {
  const now = Date.parse('2026-12-17T12:00:00Z')
  const seen = seconds => new Date(now - seconds * 1000).toISOString()

  assert.ok(rules.bridgeOnline({ status: 'ONLINE', enabled: true, last_seen_at: seen(30) }, now))
  assert.ok(!rules.bridgeOnline({ status: 'ONLINE', enabled: true, last_seen_at: seen(121) }, now))
  assert.ok(!rules.bridgeOnline({ status: 'ONLINE', enabled: false, last_seen_at: seen(5) }, now))
  assert.ok(!rules.bridgeOnline({ status: 'PAIRING', enabled: true, last_seen_at: seen(5) }, now))
  assert.ok(!rules.bridgeOnline({ status: 'ONLINE', enabled: true, last_seen_at: null }, now))

  const printer = { enabled: true, archived_at: null, ready: true }
  const bridge = { status: 'ONLINE', enabled: true, last_seen_at: seen(10) }

  assert.deepEqual(rules.printerAvailable(printer, bridge, now), { ok: true, reason: null })
  assert.equal(rules.printerAvailable({ ...printer, enabled: false }, bridge, now).ok, false)
  assert.match(rules.printerAvailable(printer, { ...bridge, last_seen_at: seen(600) }, now).reason, /offline/)
  assert.match(rules.printerAvailable({ ...printer, ready: false }, bridge, now).reason, /not ready/)
})

test('printers a bridge reports: cleaned, defaults like 1.0, entries without an id dropped', () => {
  const list = rules.parseBridgePrinters({
    printers: [
      { deviceIdentifier: ' Brady i4311 ', name: 'Brady i4311', connectionType: 'usb', dpi: 300, online: true, ready: true, batteryPercent: 140 },
      { deviceIdentifier: 'M611', connectionType: 'BLUETOOTH_BLE', dpi: 5000, supportsCut: true, ribbonOk: false },
      { name: 'no id' },
      'junk'
    ]
  })

  assert.equal(list.length, 2)
  assert.equal(list[0].deviceIdentifier, 'Brady i4311')
  assert.equal(list[0].connectionType, 'USB')
  assert.equal(list[0].transportType, 'WINDOWS_SPOOLER')
  assert.equal(list[0].batteryPercent, 100)
  assert.equal(list[0].supportsCut, null)
  assert.equal(list[1].name, 'M611')
  assert.equal(list[1].transportType, 'BRADY_WEB_BLUETOOTH')
  assert.equal(list[1].dpi, 300)
  assert.equal(list[1].ribbonOk, false)
  assert.equal(list[1].batteryPercent, null)
  assert.deepEqual(rules.parseBridgePrinters([{ deviceIdentifier: 'a' }]).map(p => p.deviceIdentifier), ['a'])
  assert.deepEqual(rules.parseBridgePrinters(null), [])
})

test('claim payload: the fields the Windows bridge reads (1.0 buildBridgeClaimJobPayload)', () => {
  const payload = rules.claimPayload({
    job: {
      id: 'j1',
      organization_id: 'o1',
      bridge_id: 'b1',
      printer_id: 'p1',
      template_id: 't1',
      template_version: 3,
      width_in: '4.000',
      height_in: '2.000',
      dpi: 300,
      artifact_type: 'PNG',
      artifact_sha256: 'ab'.repeat(32),
      copies: 2,
      orientation: 'AUTO',
      requested_by: 'u1',
      expires_at: '2026-12-18T12:00:00Z',
      status: 'DELIVERING'
    },
    printer: { windows_queue_name: 'Brady i4311', device_identifier: 'Brady i4311', bluetooth_device_id: null, bluetooth_saved_id: null, name: 'Brady i4311', display_name: 'Shop Brady' },
    artifactUrl: 'https://x/v2/api/v1/printer-bridge/v1/artifacts/j1.png?token=t'
  })

  assert.deepEqual(Object.keys(payload).sort(), [
    'bluetoothDeviceId', 'bluetoothSavedId', 'bridgeId', 'deviceIdentifier', 'expiresAt', 'jobId', 'media', 'printerId', 'printerName',
    'render', 'requestedBy', 'settings', 'status', 'template', 'tenantId', 'windowsQueueName'
  ])
  assert.deepEqual(payload.media, { widthInches: 4, heightInches: 2 })
  assert.deepEqual(payload.render, { dpi: 300, artifactType: 'PNG', artifactUrl: 'https://x/v2/api/v1/printer-bridge/v1/artifacts/j1.png?token=t', sha256: 'ab'.repeat(32) })
  assert.deepEqual(payload.settings, { copies: 2, orientation: 'AUTO', cutMode: null })
  assert.deepEqual(payload.template, { id: 't1', version: 3 })
  assert.equal(payload.printerName, 'Shop Brady')
  assert.equal(payload.expiresAt, '2026-12-18T12:00:00.000Z')
  assert.equal(rules.cleanCopies('7.8'), 7)
  assert.equal(rules.cleanCopies(500), 100)
  assert.equal(rules.cleanCopies('x'), 1)
})
