'use strict'

const assert = require('node:assert/strict')
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { dirname, join, resolve } = require('node:path')
const { test } = require('node:test')
const {
  copiedHelpers,
  findings,
  serialized,
  shrunk,
} = require('../test-placement/copied-helpers.cjs')

const ROOT = resolve(__dirname, '../..')
const SUPPORT = 'intake-server/tests/support/batch-routes.ts'
const SUITE = 'intake-server/src/processing/match/gate.service.integration.test.ts'
const READ = 'fixture.http(`/batches/${batchId}/processing/current`)'

/** The copies in a package holding these files. */
function copiesIn(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'invimport-copied-helpers-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const directory of ['intake-server/src', 'intake-server/tests']) {
    mkdirSync(join(root, directory), { recursive: true })
  }
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  return copiedHelpers(root)
}

const read = (name) =>
  `export async function ${name}(fixture, batchId) {\n  return (await ${READ}).value as Snapshot\n}\n`

test('a helper a test file copies from a support module is reported with both places', (t) => {
  const copies = copiesIn(t, { [SUPPORT]: read('snapshotOf'), [SUITE]: read('snapshot') })
  const { added, stale } = findings(copies, [])
  assert.equal(added.length, 1)
  assert.ok(added[0].includes(`snapshotOf  ${SUPPORT}:1`), added[0])
  assert.ok(added[0].includes(`snapshot  ${SUITE}:1`), added[0])
  assert.deepEqual(stale, [])
})

test('a copy is found through its formatting, comments, nesting and arrow form', (t) => {
  const copies = {
    comments: `async function read(fixture, batchId) {\n  // The newest one.\n  return (await ${READ})\n    .value as Snapshot\n}\n`,
    nested: `describe('gate', () => {\n  async function read(fixture, batchId) {\n    return (await ${READ}).value as Snapshot\n  }\n})\n`,
    arrow: `const read = async (fixture, batchId) => (await ${READ}).value as Snapshot\n`,
    expression: `const read = async function (fixture, batchId) {\n  return (await ${READ}).value as Snapshot\n}\n`,
  }
  for (const [form, text] of Object.entries(copies)) {
    const found = copiesIn(t, { [SUPPORT]: read('snapshotOf'), [SUITE]: text })
    assert.equal(findings(found, []).added.length, 1, form)
  }
})

test('sharing, a different body, a short body and repeats within one file are allowed', (t) => {
  const allowed = {
    shared: {
      [SUPPORT]: read('snapshotOf'),
      [SUITE]: "import { snapshotOf } from '#test/support/batch-routes.ts'\n",
    },
    different: {
      [SUPPORT]: read('snapshotOf'),
      [SUITE]: read('snapshot').replace('current', 'jobs'),
    },
    short: {
      [SUPPORT]: 'const noop = () => undefined\n',
      [SUITE]: 'const noop = () => undefined\n',
    },
    oneFile: {
      [SUITE]: `{\n${read('a').replace('export ', '')}}\n{\n${read('b').replace('export ', '')}}\n`,
    },
    source: { [SUPPORT]: read('snapshotOf'), 'intake-server/src/processing/read.ts': read('read') },
  }
  for (const [kind, files] of Object.entries(allowed)) {
    assert.deepEqual(findings(copiesIn(t, files), []), { added: [], stale: [] }, kind)
  }
})

test('a listed copy passes until another file copies it', (t) => {
  const files = { [SUPPORT]: read('snapshotOf'), [SUITE]: read('snapshot') }
  const copies = copiesIn(t, files)
  const [body] = copies.keys()
  const listed = [{ name: 'snapshot', files: 2, body }]
  assert.deepEqual(findings(copies, listed), { added: [], stale: [] })

  const third = copiesIn(t, { ...files, 'intake-server/src/inbox/inbox.test.ts': read('load') })
  assert.equal(findings(third, listed).added.length, 1)
})

test('a cleared copy must leave the list, and an update only ever shrinks it', (t) => {
  const copies = copiesIn(t, { [SUPPORT]: read('snapshotOf'), [SUITE]: read('snapshot') })
  const [body] = copies.keys()
  const listed = [
    { name: 'gone', files: 2, body: '0000000000000000' },
    { name: 'snapshot', files: 3, body },
  ]
  assert.equal(findings(copies, listed).stale.length, 2)
  assert.deepEqual(shrunk(copies, listed), [{ name: 'snapshot', files: 2, body }])
  assert.deepEqual(shrunk(copies, []), [])
  assert.equal(findings(copies, shrunk(copies, [])).added.length, 1)
})

test('the list is written one entry a line, and lint:tests runs the check', () => {
  const path = join(ROOT, 'tooling/test-placement/copied-helpers.json')
  const text = readFileSync(path, 'utf8')
  assert.equal(serialized(JSON.parse(text)), text)
  assert.equal(serialized([]), '[]\n')
  const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  assert.match(scripts['lint:tests'], /node tooling\/test-placement\/copied-helpers\.cjs && /)
})
