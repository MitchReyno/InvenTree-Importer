const test = require('node:test')
const assert = require('node:assert/strict')
const { INVENTREE, WIPE, clean } = require('../dev/clean.cjs')

function harness(statuses = []) {
  const commands = []
  const lines = []
  return {
    commands,
    output: () => lines.join(''),
    options: {
      target: { kind: 'local-inventree' },
      appState: undefined,
      write: true,
      run: (args) => {
        commands.push(args)
        return statuses[commands.length - 1] ?? 0
      },
      log: (text) => lines.push(text),
    },
  }
}

const RESET = [INVENTREE, 'reset', '--yes', '--keep-app']

test('a write wipes the batches, then resets InvenTree keeping the app', () => {
  const h = harness()
  assert.equal(clean(h.options), 0)
  assert.deepEqual(h.commands, [[WIPE, '--write'], RESET])
})

test('a run without --write only prints the plan and ends by saying nothing changed', () => {
  const h = harness()
  assert.equal(clean({ ...h.options, write: false }), 0)
  assert.deepEqual(h.commands, [[WIPE]])
  assert.match(h.output(), /Nothing was changed\. To do both, run: pnpm dev:clean --write\n$/)
})

test('a refused wipe leaves InvenTree alone and passes its status on', () => {
  for (const write of [true, false]) {
    const h = harness([3])
    assert.equal(clean({ ...h.options, write }), 3)
    assert.equal(h.commands.length, 1)
    assert.equal(h.output(), '')
  }
})

test('a failed reset says the batches are gone and how to finish', () => {
  const h = harness([0, 1])
  assert.equal(clean(h.options), 1)
  assert.match(h.output(), /batches are gone.*\nRun pnpm dev:inventree up, then pnpm dev:clean/)
})

test('nothing runs for another server or an explicit app state', () => {
  const h = harness()
  for (const kind of ['fake', 'read-only']) {
    assert.throws(() => clean({ ...h.options, target: { kind } }), /clean_needs_local_inventree/)
  }
  assert.throws(
    () => clean({ ...h.options, appState: '/explicit' }),
    /clean_refused_explicit_app_state/,
  )
  assert.deepEqual(h.commands, [])
})
