/**
 * Port slice 33 (Executive Walkthrough): unit tests for src/lib/forgeWalkthroughScript.ts.
 * Run: node --experimental-strip-types --test apps/web/tests/port-s33-walkthrough-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const script = require(path.join(__dirname, '../src/lib/forgeWalkthroughScript.ts'))

const { DEFAULT_SETTINGS, WALKTHROUGH_SCENES } = script

const settings = (change = {}) => ({ ...DEFAULT_SETTINGS, sceneOverrides: {}, ...change })

const studio = (change = {}) => ({
  enabled: true,
  voiceProfile: 'forge-female-warm',
  narrationSpeed: '105',
  captionsDefault: false,
  includeIntro: true,
  includeOutro: 'on',
  closingText: '  Thank you.  ',
  scenes: {},
  ...change
})

test("the script: 1.0's 22 scenes, unique ids, opening and closing cards, 2.0 routes", () => {
  assert.equal(WALKTHROUGH_SCENES.length, 22)
  assert.equal(new Set(script.SCENE_IDS).size, 22)
  assert.equal(WALKTHROUGH_SCENES[0].card, 'opening')
  assert.equal(WALKTHROUGH_SCENES.at(-1).card, 'closing')
  for (const item of WALKTHROUGH_SCENES) {
    assert.match(item.id, /^[a-z0-9-]{1,80}$/, item.id + ' fits the database key pattern')
    assert.match(item.route, /^\/[a-z-]+$/, item.id + ' route is a 2.0 page')
    assert.ok(!item.route.startsWith('/modules'), item.id + ' does not use a 1.0 route')
    assert.ok(item.narration.length > 40 && item.narration.length <= script.NARRATION_MAX)
    assert.ok(item.durationMs >= script.SCENE_MIN_MS && item.durationMs <= script.SCENE_MAX_MS)
  }

  assert.equal(WALKTHROUGH_SCENES.find(item => item.id === 'equipment').route, '/assets')
})

test('played scenes: changes applied, hidden scenes and switched-off cards left out, pages the viewer cannot open skipped', () => {
  const all = script.playedScenes(settings())

  assert.equal(all.length, 22)
  assert.deepEqual(all.map(item => item.index), [...Array(22).keys()])

  const changed = script.playedScenes(
    settings({
      includeIntro: false,
      sceneOverrides: { osha: { narrationText: 'Our OSHA story.', durationMs: 9000 }, fleet: { hidden: true } }
    })
  )

  assert.equal(changed[0].id, 'analytics')
  assert.ok(!changed.some(item => item.id === 'fleet'))
  const osha = changed.find(item => item.id === 'osha')

  assert.equal(osha.narration, 'Our OSHA story.')
  assert.equal(osha.durationMs, 9000)
  assert.equal(osha.changed, true)

  const viewer = script.playedScenes(settings(), key => ['analytics.view', 'incidents.view'].includes(key))

  assert.deepEqual(
    viewer.map(item => item.id),
    ['introduction', 'analytics', 'incidents', 'messaging', 'closing'],
    'only pages the viewer can open, plus scenes with no permission'
  )
})

test('runtime: 150 words a minute, a scene stays for its length or its narration, 1.0 thresholds', () => {
  assert.equal(script.narrationMs('one two three four five six seven eight nine ten', 100), 4000)
  assert.equal(script.narrationMs('one two three', 999), script.narrationMs('one two three', 115), 'speed is clamped')
  assert.equal(script.sceneHoldMs({ durationMs: 20000, narration: 'short' }), 20000)
  assert.ok(script.sceneHoldMs({ durationMs: 5000, narration: 'word '.repeat(150) }) >= 60000)
  assert.equal(script.formatRuntime(545000), '9:05')
  assert.equal(script.runtimeStatus(9 * 60000), 'green')
  assert.equal(script.runtimeStatus(script.RUNTIME_YELLOW_MS), 'yellow')
  assert.equal(script.runtimeStatus(script.RUNTIME_ORANGE_MS), 'orange')
  assert.equal(script.runtimeStatus(script.RUNTIME_ORANGE_MS + 1), 'red')
  const total = script.runtimeMs(script.playedScenes(settings()))

  assert.ok(total > 7 * 60000 && total < 11 * 60000, 'the standard presentation runs about 8 to 10 minutes: ' + script.formatRuntime(total))
})

test('settings input: what the studio sends becomes the database settings object', () => {
  const result = script.settingsInput(
    studio({
      scenes: {
        osha: { narrationText: '  Our OSHA story.\r\nTwo lines.  ', durationSeconds: '12', hidden: false },
        personnel: { narrationText: WALKTHROUGH_SCENES.find(item => item.id === 'personnel').narration, durationSeconds: '25' },
        fleet: { hidden: true },
        nope: { narrationText: 'ignored' }
      }
    })
  )

  assert.ok('value' in result, JSON.stringify(result))
  assert.deepEqual(result.value, {
    enabled: true,
    voice_profile: 'forge-female-warm',
    narration_speed: 105,
    captions_default: false,
    include_intro: true,
    include_outro: true,
    closing_text: 'Thank you.',
    scene_overrides: { osha: { narrationText: 'Our OSHA story.\nTwo lines.', durationMs: 12000 }, fleet: { hidden: true } }
  })
})

test('settings input: refuses bad voices, speeds, lengths, hidden cards and an empty walkthrough', () => {
  const error = input => script.settingsInput(input).error

  assert.match(error(studio({ voiceProfile: 'Joanna' })), /voices/)
  assert.match(error(studio({ narrationSpeed: '150' })), /90% to 115%/)
  assert.match(error(studio({ narrationSpeed: '99.5' })), /90% to 115%/)
  assert.match(error(studio({ closingText: 'x'.repeat(501) })), /500/)
  assert.match(error(studio({ scenes: { osha: { narrationText: 'x'.repeat(2001) } } })), /OSHA: narration/)
  assert.match(error(studio({ scenes: { osha: { durationSeconds: '2' } } })), /5 to 120 seconds/)
  assert.match(error(studio({ scenes: { introduction: { hidden: true } } })), /intro and outro/)
  const everything = Object.fromEntries(WALKTHROUGH_SCENES.filter(item => !item.card).map(item => [item.id, { hidden: true }]))

  assert.match(error(studio({ scenes: everything })), /at least one/)
})

test('settings from a row: unknown scenes, voices and junk fall back to defaults', () => {
  assert.deepEqual(script.settingsFromRow(null), settings())
  const row = script.settingsFromRow({
    enabled: false,
    voice_profile: 'robot',
    narration_speed: 110,
    captions_default: false,
    include_intro: true,
    include_outro: false,
    closing_text: '  ',
    scene_overrides: { osha: { narrationText: 'x', durationMs: 6000, hidden: 'yes', extra: 1 }, gone: { hidden: true } }
  })

  assert.equal(row.enabled, false)
  assert.equal(row.voiceProfile, script.DEFAULT_VOICE)
  assert.equal(row.narrationSpeed, 110)
  assert.equal(row.closingText, null)
  assert.deepEqual(row.sceneOverrides, { osha: { narrationText: 'x', durationMs: 6000 } })
})

test('share links: token shape, PINs, expiry choices and statuses', () => {
  assert.ok(script.isShareToken('A'.repeat(43)))
  assert.ok(script.isShareToken('abc_DEF-123'.padEnd(43, 'z')))
  assert.ok(!script.isShareToken('A'.repeat(42)))
  assert.ok(!script.isShareToken('A'.repeat(42) + '/'))
  assert.ok(!script.isShareToken(null))
  assert.equal(script.pinProblem('1234'), null)
  assert.match(script.pinProblem('12a4'), /4 to 12 digits/)
  assert.match(script.pinProblem('123'), /4 to 12 digits/)

  assert.deepEqual(script.shareInput({ label: ' Board ', days: '30', pin: '', chapters: true }), { label: 'Board', days: 30, pin: null, chapters: true })
  assert.match(script.shareInput({ label: '', days: '30' }).error, /name/)
  assert.match(script.shareInput({ label: 'x', days: '365' }).error, /expires/)
  assert.match(script.shareInput({ label: 'x', days: '7', pin: '12' }).error, /4 to 12/)
  assert.equal(script.shareInput({ label: 'x', days: '7', pin: '2468', chapters: false }).pin, '2468')

  const now = Date.parse('2026-12-17T12:00:00Z')

  assert.equal(script.shareStatus({ revoked_at: null, expires_at: '2026-12-18T00:00:00Z' }, now), 'open')
  assert.equal(script.shareStatus({ revoked_at: null, expires_at: '2026-12-17T11:00:00Z' }, now), 'expired')
  assert.equal(script.shareStatus({ revoked_at: '2026-12-16T00:00:00Z', expires_at: '2026-12-18T00:00:00Z' }, now), 'revoked')
  for (const state of ['limited', 'not_found', 'expired', 'revoked', 'off']) assert.ok(script.shareMessage(state).length > 10)
})
