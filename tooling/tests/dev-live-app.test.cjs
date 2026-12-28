const assert = require('node:assert/strict')
const { test } = require('node:test')
const { designationRequest, openLiveApp, refusalLines } = require('../dev/live-app.cjs')
const { LiveSourceError } = require('../dev/live-source.cjs')

const LIVE = { kind: 'read-only', origin: 'https://inventory.example.invalid', live: true }
const COMMAND = ['--designate', `--confirm-origin=${LIVE.origin}`, '--label=Workshop']

/** The live app with each thing it asks recorded in order. */
function opened({ target = LIVE, designation = null, ...overrides } = {}) {
  const calls = []
  const record = (name) => async (value) => {
    calls.push(name)
    return value
  }
  const source = {
    requireMainSource: async () => {
      calls.push('main')
      return { digest: 'd', commit: 'c'.repeat(40) }
    },
    requireSameSource: async (_repository, digest) => {
      calls.push(`same:${digest}`)
    },
    watchLiveSource: async (_repository, digest, _changed) => {
      calls.push(`watch:${digest}`)
      return () => calls.push('unwatch')
    },
    ...overrides.source,
  }
  const writerFiles = {
    requireDesignatedApp: record('designated?'),
    requireUndesignatedApp: record('undesignated?'),
    removeLocalRunnerConfig: async (root) => calls.push(`remove:${root}`),
    ...overrides.writerFiles,
  }
  const open = openLiveApp({ target, designation, repository: '/r', env: {}, writerFiles, source })
  return { calls, open }
}

test('only the live app has its source checked, and every other start is left as it was', async () => {
  const { live: _live, ...reading } = LIVE
  for (const target of [reading, { kind: 'fake' }, { kind: 'local-inventree' }]) {
    const { calls, open } = opened({ target })
    assert.equal(await open, null)
    assert.deepEqual(calls, [])
  }
  const { calls, open } = opened()
  assert.equal((await open).commit, 'c'.repeat(40))
  assert.deepEqual(calls, ['main'])
})

test('a live app claims its state, compares the source it checked, and leaves no runner file', async () => {
  const { calls, open } = opened()
  const live = await open
  await live.claim('/state/live')
  await live.watch(() => {})
  await live.requireSameSource()
  live.closeWatch()
  await live.removeRunnerConfig()
  assert.deepEqual(calls, [
    'main',
    'designated?',
    'watch:d',
    'same:d',
    'unwatch',
    'remove:/state/live',
  ])
})

test('a state that is refused is not touched afterwards', async () => {
  const { calls, open } = opened({
    writerFiles: {
      requireDesignatedApp: async () => {
        throw new Error('live_app_not_designated')
      },
    },
  })
  const live = await open
  await assert.rejects(live.claim('/state/other'), { message: 'live_app_not_designated' })
  live.closeWatch()
  await live.removeRunnerConfig()
  assert.deepEqual(calls, ['main'])
})

test('designating asks for a state that is not designated yet', async () => {
  const designation = designationRequest(COMMAND, LIVE)
  assert.deepEqual(designation, { confirmOrigin: LIVE.origin, label: 'Workshop' })
  const { calls, open } = opened({ designation })
  await (await open).claim('/state/live')
  assert.deepEqual(calls, ['main', 'undesignated?'])
})

test('a designation needs live settings, the address retyped and a name', () => {
  assert.equal(designationRequest([], LIVE), null)
  assert.equal(designationRequest(['--reap-agents'], LIVE), null)
  const { live: _live, ...reading } = LIVE
  const cases = [
    [['--designate'], LIVE, 'explicit_designation_arguments_required'],
    [COMMAND.slice(0, 2), LIVE, 'explicit_designation_arguments_required'],
    [[...COMMAND, '--yes'], LIVE, 'explicit_designation_arguments_required'],
    [COMMAND, reading, 'live_settings_required'],
    [COMMAND, { kind: 'local-inventree' }, 'live_settings_required'],
    [
      ['--designate', '--confirm-origin=https://another.example.invalid', '--label=Workshop'],
      LIVE,
      'designation_not_confirmed',
    ],
    [
      ['--designate', `--confirm-origin=${LIVE.origin}/`, '--label=Workshop'],
      LIVE,
      'designation_not_confirmed',
    ],
  ]
  for (const [argv, target, message] of cases) {
    assert.throws(() => designationRequest(argv, target), { message }, argv.join(' '))
  }
})

test('a refusal prints its code, then what to do about it', () => {
  const error = new LiveSourceError('live_app_source_changed', ['  tooling/dev.cjs'])
  assert.deepEqual(refusalLines(error, error.message), [
    'live_app_source_changed',
    '  tooling/dev.cjs',
  ])
  assert.deepEqual(refusalLines(new Error('other'), 'other'), ['other'])
})
