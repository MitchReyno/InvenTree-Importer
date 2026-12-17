import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'

const require = createRequire(import.meta.url)
const root = resolve(import.meta.dirname, '../..')
const tool = (name) => require(join(root, 'tooling/test-obligations', name))

const { check, GAP_LIST, KINDS, update } = tool('check.cjs')
const { formatGapList } = tool('gap-list.cjs')
const { REGISTER, parseRegister } = tool('register.cjs')

const INTEGRATION = 'intake-server/tests/capture/batches.integration.test.ts'
const FUNCTIONAL = 'intake-server/tests/media/pipeline.functional.test.ts'
const UNIT = 'intake-server/src/capture/batches.test.ts'
const FEATURE = 'frontend/src/App.capture.feature.test.tsx'
const COMPONENT = 'frontend/src/components/Tile.test.tsx'
const JOURNEY = 'e2e/journeys/capture.spec.ts'

const TREE = {
  'openspec/specs/capture-records/spec.md': '# capture-records\n',
  'openspec/specs/capture-media/spec.md': '# capture-media\n',
  'openspec/specs/ui-design-system/spec.md': '# ui-design-system\n',
  [INTEGRATION]: '',
  [FUNCTIONAL]: '',
  [UNIT]: '',
  [FEATURE]: '',
  [COMPONENT]: '',
  [JOURNEY]: '',
}

const CREATE = {
  id: 'capture-create-batch',
  name: 'Create a batch',
  specs: ['capture-records'],
  process: false,
  server: [INTEGRATION],
  ui: [FEATURE],
}

const PIPELINE = {
  id: 'capture-media-pipeline',
  name: 'A retained original is decoded',
  specs: ['capture-media'],
  process: true,
  server: [FUNCTIONAL],
}

const NO_FLOW = [{ spec: 'ui-design-system', reason: 'Rules of appearance.' }]

const registerOf = (lists) => `${JSON.stringify(lists, null, 2)}\n`
const listOf = (...entries) =>
  formatGapList(
    KINDS,
    entries.map((entry) => {
      const [file, kind] = entry.split(' ')
      return { file, kind }
    }),
  )

function write(directory, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, path)), { recursive: true })
    writeFileSync(join(directory, path), text)
  }
}

function git(directory, ...args) {
  return execFileSync('git', args, { cwd: directory, encoding: 'utf8' })
}

/** A repository whose first commit holds the tree and `files`, with `origin/main` there. */
function repository(t, files) {
  const directory = mkdtempSync(join(tmpdir(), 'test-obligations-flows-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  write(directory, { ...TREE, ...files })
  git(directory, 'init', '--quiet', '--initial-branch=main')
  git(directory, 'config', 'user.email', 'fixture@example.invalid')
  git(directory, 'config', 'user.name', 'fixture')
  git(directory, 'add', '--all')
  git(directory, 'commit', '--quiet', '--message', 'base')
  git(directory, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  return directory
}

/** A repository whose register holds these lists, with an empty gap list. */
const registered = (t, lists, gaps = []) =>
  repository(t, { [REGISTER]: registerOf(lists), [GAP_LIST]: listOf(...gaps) })

const HELD = { flows: [CREATE, PIPELINE], specsWithoutFlow: NO_FLOW }

const found = (directory) =>
  check({ root: directory }).violations.map(
    ({ rule, file, message }) => `${rule} ${file}: ${message}`,
  )

const rules = (directory) =>
  check({ root: directory }).violations.map(({ rule, file }) => `${rule} ${file}`)

// ----- the register's text -----

test('a flow has an ID, a name, specs, a process mark and at least one side', () => {
  const errors = (flow) => parseRegister(registerOf({ flows: [flow] })).errors
  assert.deepEqual(errors(CREATE), [])
  assert.deepEqual(errors(PIPELINE), [])
  const { server, ui, ...sideless } = CREATE
  assert.ok(server && ui)
  for (const flow of [
    sideless,
    { ...CREATE, id: 'Create Batch' },
    { ...CREATE, name: '' },
    { ...CREATE, specs: [] },
    { ...CREATE, specs: ['b', 'a'] },
    { ...CREATE, process: 'no' },
    { ...CREATE, server: FEATURE },
    { ...CREATE, ui: [FEATURE, FEATURE] },
    { ...CREATE, owner: 'someone' },
    { ...sideless, ui: [FEATURE], process: true },
  ]) {
    assert.equal(errors(flow).length, 1, JSON.stringify(flow))
  }
})

test('flows, retired flows and specs without a flow are sorted and not repeated', () => {
  const errors = (lists) => parseRegister(registerOf(lists)).errors
  assert.deepEqual(errors({ flows: [PIPELINE, CREATE] }), ['flows[1] is not sorted'])
  assert.deepEqual(errors({ flows: [CREATE, CREATE] }), ['flows[1] repeats capture-create-batch'])
  const retired = { id: 'old', reason: 'Merged.', replacedBy: 'capture-create-batch' }
  assert.deepEqual(errors({ retiredFlows: [retired, { ...retired, side: 'ui' }] }), [])
  assert.equal(errors({ retiredFlows: [{ ...retired, side: 'both' }] }).length, 1)
  assert.equal(errors({ retiredFlows: [{ id: 'old', reason: 'Merged.' }] }).length, 1)
  assert.equal(errors({ specsWithoutFlow: [{ spec: 'a' }] }).length, 1)
  assert.equal(errors({ retiredFlows: [{ ...retired, reason: '  ' }] }).length, 1)
  assert.equal(errors({ specsWithoutFlow: [{ spec: 'a', reason: ' ' }] }).length, 1)
  assert.deepEqual(errors({ flows: null }), ['flows is not a list'])
})

// ----- the tests a flow names -----

test('a register whose flows name tests of the right kind passes', (t) => {
  assert.deepEqual(found(registered(t, HELD)), [])
})

test('a flow test that does not exist is refused', (t) => {
  const gone = 'intake-server/tests/capture/gone.integration.test.ts'
  const directory = registered(t, { ...HELD, flows: [{ ...CREATE, server: [gone] }, PIPELINE] })
  assert.deepEqual(found(directory), [`flow-test capture-create-batch: ${gone} does not exist`])
})

test('a test of a kind that cannot prove a side is refused', (t) => {
  for (const [side, path, kinds] of [
    ['server', UNIT, 'an integration test, a functional test or an end-to-end journey'],
    ['server', FEATURE, 'an integration test, a functional test or an end-to-end journey'],
    ['ui', COMPONENT, 'a feature test or an end-to-end journey'],
    ['ui', INTEGRATION, 'a feature test or an end-to-end journey'],
  ]) {
    const flows = [{ ...CREATE, [side]: [path] }, PIPELINE]
    assert.deepEqual(
      found(registered(t, { ...HELD, flows })),
      [`flow-test capture-create-batch: ${path} cannot prove the ${side} side. It takes ${kinds}`],
      path,
    )
  }
})

test('an end-to-end journey proves either side', (t) => {
  const flows = [{ ...CREATE, server: [JOURNEY], ui: [JOURNEY] }, PIPELINE]
  assert.deepEqual(found(registered(t, { ...HELD, flows })), [])
})

test('a journey is any file the journeys’ runner collects, and a directory is no test', (t) => {
  const nested = 'e2e/journeys/capture/media.test.ts'
  const directory = repository(t, {
    [nested]: '',
    'e2e/journeys/folder.spec.ts/keep.txt': '',
    [REGISTER]: registerOf({ ...HELD, flows: [{ ...CREATE, ui: [nested] }, PIPELINE] }),
    [GAP_LIST]: listOf(),
  })
  assert.deepEqual(found(directory), [])
  const folder = 'e2e/journeys/folder.spec.ts'
  write(directory, {
    [REGISTER]: registerOf({ ...HELD, flows: [{ ...CREATE, ui: [folder] }, PIPELINE] }),
  })
  assert.deepEqual(found(directory), [`flow-test capture-create-batch: ${folder} does not exist`])
})

test('a flow test is named by a plain path from the root', (t) => {
  const around = 'e2e/journeys/../journeys/capture.spec.ts'
  const flows = [{ ...CREATE, ui: [around] }, PIPELINE]
  assert.deepEqual(found(registered(t, { ...HELD, flows })), [
    `flow-test capture-create-batch: ${around} is not a plain path from the repository's root`,
  ])
})

test('a file under a linked directory is no flow test', (t) => {
  const linked = 'e2e/journeys/linked/capture.spec.ts'
  const directory = registered(t, { ...HELD, flows: [{ ...CREATE, ui: [linked] }, PIPELINE] })
  write(directory, { 'e2e/elsewhere/capture.spec.ts': '' })
  symlinkSync(join(directory, 'e2e/elsewhere'), join(directory, 'e2e/journeys/linked'))
  assert.deepEqual(found(directory), [`flow-test capture-create-batch: ${linked} does not exist`])
})

test('a flow that comes to cross a process names a functional test, gap or no gap', (t) => {
  const SERVER_GAP = 'flows/capture-create-batch server-flow-test'
  const unproved = { ...CREATE, server: [] }
  const directory = registered(t, { ...HELD, flows: [unproved, PIPELINE] }, [SERVER_GAP])
  assert.deepEqual(found(directory), [])
  write(directory, {
    [REGISTER]: registerOf({ ...HELD, flows: [{ ...unproved, process: true }, PIPELINE] }),
  })
  assert.deepEqual(rules(directory), ['flow-test capture-create-batch'])
  write(directory, {
    [REGISTER]: registerOf({
      ...HELD,
      flows: [{ ...unproved, process: true, server: [FUNCTIONAL] }, PIPELINE],
    }),
    [GAP_LIST]: listOf(),
  })
  assert.deepEqual(found(directory), [])
})

test('a flow that crosses a process needs a functional test, whatever else it names', (t) => {
  for (const server of [[INTEGRATION], [JOURNEY, INTEGRATION].sort()]) {
    const flows = [CREATE, { ...PIPELINE, server }]
    assert.deepEqual(
      found(registered(t, { ...HELD, flows })),
      [
        'flow-test capture-media-pipeline: the flow crosses a process, so its server side needs a functional test',
      ],
      server.join(' '),
    )
  }
  const flows = [CREATE, { ...PIPELINE, server: [INTEGRATION, FUNCTIONAL] }]
  assert.deepEqual(found(registered(t, { ...HELD, flows })), [])
})

// ----- the specs -----

test('every spec directory is named by a flow or by a reason, and by only one of them', (t) => {
  assert.deepEqual(found(registered(t, { ...HELD, specsWithoutFlow: [] })), [
    `flow-spec openspec/specs/ui-design-system: no flow names this capability. Name it in a flow of ${REGISTER}, or in specsWithoutFlow with the reason`,
  ])
  const both = [{ spec: 'capture-records', reason: 'None.' }, ...NO_FLOW]
  assert.deepEqual(rules(registered(t, { ...HELD, specsWithoutFlow: both })), [
    'flow-spec openspec/specs/capture-records',
  ])
})

test('a flow or a reason that names a capability with no spec directory is refused', (t) => {
  const flows = [{ ...CREATE, specs: ['capture-records', 'no-such-spec'] }, PIPELINE]
  assert.deepEqual(rules(registered(t, { ...HELD, flows })), ['flow-spec capture-create-batch'])
  const reasons = [{ spec: 'gone-spec', reason: 'None.' }, ...NO_FLOW]
  assert.deepEqual(rules(registered(t, { ...HELD, specsWithoutFlow: reasons })), [
    'flow-spec openspec/specs/gone-spec',
  ])
})

test('a new spec directory fails until the register names it', (t) => {
  const directory = registered(t, HELD)
  write(directory, { 'openspec/specs/new-thing/spec.md': '# new-thing\n' })
  assert.deepEqual(rules(directory), ['flow-spec openspec/specs/new-thing'])
})

// ----- against the comparison commit -----

test('a flow the comparison had may not go, unless it is retired with a replacement', (t) => {
  const directory = registered(t, HELD)
  const without = { flows: [PIPELINE], specsWithoutFlow: [...NO_FLOW] }
  const reason = { spec: 'capture-records', reason: 'None.' }
  write(directory, {
    [REGISTER]: registerOf({ ...without, specsWithoutFlow: [reason, ...NO_FLOW] }),
  })
  assert.deepEqual(found(directory), [
    `flow-removed capture-create-batch: the comparison's register held this flow. Keep it, or move it to retiredFlows in ${REGISTER} with a reason and the flow that replaces it`,
  ])
  const retired = { id: 'capture-create-batch', reason: 'Merged.', replacedBy: PIPELINE.id }
  write(directory, {
    [REGISTER]: registerOf({
      ...without,
      specsWithoutFlow: [reason, ...NO_FLOW],
      retiredFlows: [retired],
    }),
  })
  assert.deepEqual(found(directory), [])
})

test('a side or a process mark the comparison had may not go, unless it is retired', (t) => {
  const directory = registered(t, HELD)
  const { ui, ...serverOnly } = CREATE
  assert.ok(ui)
  const unmarked = { ...PIPELINE, process: false }
  write(directory, { [REGISTER]: registerOf({ ...HELD, flows: [serverOnly, unmarked] }) })
  assert.deepEqual(rules(directory), [
    'flow-removed capture-create-batch',
    'flow-removed capture-media-pipeline',
  ])
  const retiredFlows = [
    { id: CREATE.id, side: 'ui', reason: 'The screen is gone.', replacedBy: PIPELINE.id },
    { id: PIPELINE.id, side: 'process', reason: 'Decoded in process.', replacedBy: PIPELINE.id },
  ]
  write(directory, {
    [REGISTER]: registerOf({ ...HELD, flows: [serverOnly, unmarked], retiredFlows }),
  })
  assert.deepEqual(found(directory), [])
})

test('a retired flow names a flow the register holds, and is not itself held', (t) => {
  const retired = { id: 'old-flow', reason: 'Merged.', replacedBy: 'no-such-flow' }
  assert.deepEqual(rules(registered(t, { ...HELD, retiredFlows: [retired] })), [
    'flow-retired old-flow',
  ])
  const held = { id: CREATE.id, reason: 'Merged.', replacedBy: PIPELINE.id }
  assert.deepEqual(rules(registered(t, { ...HELD, retiredFlows: [held] })), [
    `flow-retired ${CREATE.id}`,
  ])
  const side = { id: CREATE.id, side: 'ui', reason: 'Gone.', replacedBy: PIPELINE.id }
  assert.deepEqual(rules(registered(t, { ...HELD, retiredFlows: [side] })), [
    `flow-retired ${CREATE.id}`,
  ])
})

test('a comparison register that cannot be read is reported, and is not an empty one', (t) => {
  const directory = repository(t, { [REGISTER]: '{ not json', [GAP_LIST]: listOf() })
  write(directory, { [REGISTER]: registerOf(HELD) })
  assert.deepEqual(rules(directory), [`comparison-register ${REGISTER}`])
})

test('a list the checker does not know in the comparison register does not hide a removed flow', (t) => {
  const directory = registered(t, { ...HELD, later: [] })
  const reasons = [{ spec: 'capture-records', reason: 'None.' }, ...NO_FLOW]
  write(directory, { [REGISTER]: registerOf({ flows: [PIPELINE], specsWithoutFlow: reasons }) })
  assert.deepEqual(rules(directory), ['flow-removed capture-create-batch'])
})

// ----- sides with no test -----

const UNPROVED = { ...CREATE, ui: [] }
const GAP = 'flows/capture-create-batch ui-flow-test'

test('a side with no test is on the gap list, and nowhere else', (t) => {
  const lists = { ...HELD, flows: [UNPROVED, PIPELINE] }
  assert.deepEqual(found(registered(t, lists)), [
    `no-ui-flow-test flows/capture-create-batch: the flow's ui side names no test. Name the test that proves it in ${REGISTER}`,
  ])
  assert.deepEqual(found(registered(t, lists, [GAP])), [])
})

test('a gap entry for a side that has its test, or for no flow, is stale', (t) => {
  assert.deepEqual(rules(registered(t, HELD, [GAP])), ['stale-entry flows/capture-create-batch'])
  assert.deepEqual(rules(registered(t, HELD, ['flows/no-such-flow server-flow-test'])), [
    'stale-entry flows/no-such-flow',
  ])
})

test('a flow side is never added to the gap list after the list first holds the kind', (t) => {
  const directory = registered(t, HELD)
  write(directory, {
    [REGISTER]: registerOf({ ...HELD, flows: [UNPROVED, PIPELINE] }),
    [GAP_LIST]: listOf(GAP),
  })
  assert.deepEqual(found(directory), [
    'new-entry flows/capture-create-batch: a flow side is not added to the gap list. A new flow, or a new side of one, arrives with its test',
  ])
  assert.deepEqual(update({ root: directory }), { added: 0, removed: 1 })
  assert.deepEqual(rules(directory), ['no-ui-flow-test flows/capture-create-batch'])
})

test('--update writes the sides with no test when the comparison list does not hold the kind', (t) => {
  const before = '# kinds: unit-test, integration-test, functional-test\n'
  const directory = repository(t, {
    [REGISTER]: registerOf({}),
    [GAP_LIST]: before,
  })
  write(directory, { [REGISTER]: registerOf({ ...HELD, flows: [UNPROVED, PIPELINE] }) })
  assert.deepEqual(update({ root: directory }), { added: 1, removed: 0 })
  assert.equal(readFileSync(join(directory, GAP_LIST), 'utf8'), listOf(GAP))
  assert.deepEqual(found(directory), [])
})

test('a stale header does not reopen the list to flow sides once the comparison holds flows', (t) => {
  const before = '# kinds: unit-test, integration-test, functional-test\n'
  const directory = repository(t, { [REGISTER]: registerOf(HELD), [GAP_LIST]: before })
  write(directory, { [REGISTER]: registerOf({ ...HELD, flows: [UNPROVED, PIPELINE] }) })
  assert.deepEqual(update({ root: directory }), { added: 0, removed: 0 })
  assert.deepEqual(rules(directory), ['no-ui-flow-test flows/capture-create-batch'])
})

test('a gap the comparison listed for a side that had its test does not cover emptying it', (t) => {
  const directory = registered(t, HELD, [GAP])
  write(directory, { [REGISTER]: registerOf({ ...HELD, flows: [UNPROVED, PIPELINE] }) })
  assert.deepEqual(rules(directory), ['new-entry flows/capture-create-batch'])
})

// ----- this repository -----

test('every flow of this repository names its specs, and every spec is accounted for', () => {
  const register = parseRegister(readFileSync(join(root, REGISTER), 'utf8'))
  assert.deepEqual(register.errors, [])
  assert.ok(register.flows.length > 0)
  const violations = check({ root }).violations.filter(({ rule }) => rule.startsWith('flow-'))
  assert.deepEqual(violations, [])
})
