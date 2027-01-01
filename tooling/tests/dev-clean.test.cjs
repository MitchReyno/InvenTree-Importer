const test = require('node:test')
const assert = require('node:assert/strict')
const { mkdtemp, mkdir, readdir, realpath, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { INVENTREE, WIPE, clean, removeWitnesses } = require('../dev/clean.cjs')

function harness(statuses = []) {
  const commands = []
  const steps = []
  const lines = []
  return {
    steps,
    output: () => lines.join(''),
    options: {
      target: { kind: 'local-inventree' },
      appState: undefined,
      write: true,
      run: (args) => {
        commands.push(args)
        steps.push(args)
        return statuses[commands.length - 1] ?? 0
      },
      log: (text) => lines.push(text),
      pause: async () => {
        steps.push('pause')
        return async () => steps.push('resume')
      },
      clearWitnesses: async () => steps.push('witnesses'),
    },
  }
}

test('a write wipes the batches, then their witnesses, then InvenTree, keeping the app', async () => {
  const h = harness()
  assert.equal(await clean(h.options), 0)
  assert.deepEqual(h.steps, [
    'pause',
    [WIPE, '--write'],
    'witnesses',
    [INVENTREE, 'reset', '--keep-app', '--write'],
    'resume',
  ])
})

test('a run without --write only prints both plans and ends by saying nothing changed', async () => {
  const h = harness()
  assert.equal(await clean({ ...h.options, write: false }), 0)
  assert.deepEqual(h.steps, [[WIPE], [INVENTREE, 'reset', '--keep-app']])
  assert.match(h.output(), /Nothing was changed\. To do both, run: pnpm dev:clean --write\n$/)
})

test('a refused wipe leaves InvenTree alone and passes its status on', async () => {
  for (const write of [true, false]) {
    const h = harness([3])
    assert.equal(await clean({ ...h.options, write }), 3)
    assert.deepEqual(h.steps, write ? ['pause', [WIPE, '--write'], 'resume'] : [[WIPE]])
    assert.equal(h.output(), '')
  }
})

test('a failed reset says the batches are gone and how to finish', async () => {
  const h = harness([0, 1])
  assert.equal(await clean(h.options), 1)
  assert.match(h.output(), /batches are gone.*\nRun pnpm dev:inventree up, then pnpm dev:clean/)
})

test('witnesses that cannot be removed stop it before the reset, and it says how to finish', async () => {
  const h = harness()
  const clearWitnesses = async () => {
    throw new Error('development_app_running')
  }
  await assert.rejects(clean({ ...h.options, clearWitnesses }), /development_app_running/)
  assert.deepEqual(h.steps, ['pause', [WIPE, '--write'], 'resume'])
  assert.match(h.output(), /batches are gone/)
})

test('nothing runs for another server or an explicit app state', async () => {
  const h = harness()
  for (const kind of ['fake', 'read-only']) {
    await assert.rejects(clean({ ...h.options, target: { kind } }), /clean_needs_local_inventree/)
  }
  await assert.rejects(
    clean({ ...h.options, appState: '/explicit' }),
    /clean_refused_explicit_app_state/,
  )
  assert.deepEqual(h.steps, [])
})

test('witnesses go and the activation stays; anything unexpected is left alone', async (t) => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'dev-clean-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  // An app that never wrote has no gate.
  await removeWitnesses(root)
  const gate = join(root, 'retained/gate')
  const witnesses = join(gate, 'witnesses')
  await mkdir(witnesses, { recursive: true })
  await writeFile(join(gate, 'activation.json'), '{}')
  const names = ['1', '2'].map((digit) => `${digit.repeat(8)}-1111-4111-8111-111111111111.json`)
  for (const name of [...names, 'notes.txt']) {
    await writeFile(join(witnesses, name), '{}')
  }
  await assert.rejects(removeWitnesses(root), /unexpected_gate_contents/)
  assert.equal((await readdir(witnesses)).length, 3)
  await rm(join(witnesses, 'notes.txt'))
  await removeWitnesses(root)
  assert.deepEqual(await readdir(witnesses), [])
  assert.deepEqual((await readdir(gate)).sort(), ['activation.json', 'witnesses'])
})
