import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { TABLE, move, rewrite } from '../test-placement/intake-move.cjs'
import {
  buildTable,
  checkTable,
  proposeSubject,
  sourceUse,
} from '../test-placement/intake-subjects.cjs'

const root = resolve(import.meta.dirname, '../..')
const X = "import { x } from '#/a/x.ts'\nx()\n"
const base = {
  'intake-server/package.json': JSON.stringify({
    type: 'module',
    imports: { '#/*': './src/*', '#test/*': './tests/*' },
  }),
  'intake-server/src/config.ts': 'export const config = () => 1',
  'intake-server/src/a/x.ts': 'export const x = () => 1',
  'intake-server/src/a/deep/y.ts': 'export const y = () => 1',
  'intake-server/src/a/index.ts': "export { x } from './x.ts'",
  'intake-server/src/b/z.ts': 'export const z = () => 1',
  'intake-server/src/api/server.ts': 'export const createServer = () => 1',
  'intake-server/tests/support/value.ts': 'export const value = 1',
  'intake-server/tests/a/one.test.ts': X,
  'intake-server/scripts/tool.cjs': '',
  'tooling/test-placement/intake-rules.cjs': 'module.exports = { subjectPlacement: false }\n',
  'tooling/deployment/tests/dispatch/smoke.sh': 'run tests/agents/vm.functional.test.ts\n',
  '.github/workflows/deep.yml': '- file: tests/a/pinned.integration.test.ts\n',
}
const one = {
  from: 'tests/a/one.test.ts',
  to: 'src/a/x.test.ts',
  rule: 1,
  subjects: ['src/a/x.ts'],
  why: 'calls x',
}

/** A scratch repository holding `base` plus `files`; a null value leaves a base file out. */
function repository(t, files = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'intake-table-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  for (const [path, source] of Object.entries({ ...base, ...files })) {
    if (source !== null) {
      mkdirSync(dirname(join(directory, path)), { recursive: true })
      writeFileSync(join(directory, path), source)
    }
  }
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' })
  git('init', '-q')
  git('add', '.')
  const intake = join(directory, 'intake-server')
  return {
    directory,
    intake,
    read: (path) => readFileSync(join(directory, path), 'utf8'),
    problems: (rows) => checkTable(rows, { intake, root: directory }),
    move: (rows) => move(directory, rows),
  }
}

/** The problems of one row over the base tree with one test file `from` holding `source`. */
function rowProblems(t, row, source = X, extra = {}) {
  const files = {
    'intake-server/tests/a/one.test.ts': null,
    ['intake-server/' + row.from]: source,
    ...extra,
  }
  return repository(t, files).problems([row])
}

test('use counts ignore types and count calls on runtime names', (t) => {
  const { intake } = repository(t, {
    'intake-server/tests/a/one.test.ts': [
      "import { x } from '#/a/x.ts'",
      "import type { y } from '#/a/deep/y.ts'",
      "import { value } from '#test/support/value.ts'",
      "const { z } = await import('#/b/z.ts')",
      'x(); x(); z; value',
    ].join('\n'),
  })
  assert.deepEqual(sourceUse('tests/a/one.test.ts', intake), {
    use: { 'src/a/x.ts': { used: 2, called: 2 }, 'src/b/z.ts': { used: 1, called: 0 } },
    support: ['support/value.ts'],
  })
})

test('a proposal names one dominant module, one area or several', () => {
  const use = (counts) =>
    Object.fromEntries(
      Object.entries(counts).map(([module, called]) => [module, { used: called, called }]),
    )
  assert.deepEqual(proposeSubject(use({ 'src/a/x.ts': 9, 'src/b/z.ts': 1 })), {
    rule: 1,
    subjects: ['src/a/x.ts'],
    status: 'clear',
  })
  assert.equal(proposeSubject(use({ 'src/a/x.ts': 5, 'src/a/deep/y.ts': 4 })).rule, 2)
  assert.equal(proposeSubject(use({ 'src/a/x.ts': 5, 'src/b/z.ts': 4 })).rule, 3)
  // A builder module does not outvote the module under test.
  assert.deepEqual(proposeSubject(use({ 'src/config.ts': 20, 'src/a/x.ts': 2 })).subjects, [
    'src/a/x.ts',
  ])
  assert.deepEqual(proposeSubject({}), { rule: 3, subjects: [], status: 'look' })
})

test('a decision becomes a destination by its rule', (t) => {
  const { intake, directory } = repository(t, {
    'intake-server/tests/a/pinned.integration.test.ts': X,
    'intake-server/tests/agents/vm.functional.test.ts': X,
  })
  const decide = (decision) => buildTable([{ why: 'w', ...decision }], intake, directory)[0].to
  const subjects = ['src/a/x.ts']
  assert.equal(decide({ from: 'tests/a/one.test.ts', rule: 1, subjects }), 'src/a/x.test.ts')
  assert.equal(
    decide({
      from: 'tests/a/one.test.ts',
      rule: 1,
      subjects,
      behaviour: 'edge',
      kind: 'integration',
    }),
    'src/a/x.edge.integration.test.ts',
  )
  assert.equal(
    decide({ from: 'tests/a/pinned.integration.test.ts', rule: 1, subjects, behaviour: 'edge' }),
    'src/a/pinned.integration.test.ts',
  )
  assert.equal(
    decide({ from: 'tests/a/one.test.ts', rule: 2, subjects: ['src/a/x.ts', 'src/a/deep/y.ts'] }),
    'src/a/one.test.ts',
  )
  assert.equal(
    decide({ from: 'tests/a/one.test.ts', rule: 3, subjects, testsArea: 'app' }),
    'tests/app/one.test.ts',
  )
  assert.equal(
    decide({ from: 'tests/agents/vm.functional.test.ts', rule: 1, subjects }),
    'tests/agents/vm.functional.test.ts',
  )
})

test('a split part is placed like a file of its own', (t) => {
  const { intake, directory } = repository(t)
  const [row] = buildTable(
    [
      {
        ...one,
        to: undefined,
        split: [
          { cases: ['a'], rule: 1, subjects: ['src/a/x.ts'], behaviour: 'edge' },
          { cases: ['b'], rule: 1, subjects: ['src/b/z.ts'] },
        ],
      },
    ],
    intake,
    directory,
  )
  assert.deepEqual(
    row.split.map((part) => [part.to, part.kind]),
    [
      ['src/a/x.edge.test.ts', 'unit'],
      ['src/b/z.test.ts', 'unit'],
    ],
  )
})

test('a table matching the tree passes before and after the move', (t) => {
  const tree = repository(t)
  assert.deepEqual(tree.problems([one]), [])
  assert.deepEqual(tree.move([one]), [])
  assert.deepEqual(tree.problems([one]), [])
  assert.equal(tree.read('intake-server/src/a/x.test.ts'), X)
  assert.equal(tree.read('intake-server/tests/placement.json'), '[]\n')
  assert.match(tree.read('tooling/test-placement/intake-rules.cjs'), /subjectPlacement: true/)
})

test('a half-moved tree is refused', (t) => {
  const second = { ...one, from: 'tests/a/two.test.ts', to: 'src/a/x.two.test.ts' }
  const tree = repository(t, { 'intake-server/tests/a/two.test.ts': X })
  assert.deepEqual(tree.problems([one, second]), [])
  renameSync(join(tree.intake, one.from), join(tree.intake, one.to))
  assert.match(tree.problems([one, second])[0], /^half-moved/)
  // A copy that leaves its source behind is not a finished move either.
  writeFileSync(join(tree.intake, second.to), X)
  assert.match(tree.problems([one, second])[0], /^half-moved/)
  rmSync(join(tree.intake, second.from))
  assert.deepEqual(tree.problems([one, second]), [])
})

test('every test file has one row, and no two rows share a path', (t) => {
  const tree = repository(t, { 'intake-server/src/a/extra.test.ts': X })
  assert.deepEqual(tree.problems([one]), ['missing-row: src/a/extra.test.ts'])
  const extra = { ...one, from: 'src/a/extra.test.ts' }
  assert.deepEqual(tree.problems([one, extra]), ['duplicate-destination: src/a/x.test.ts'])
  assert.deepEqual(tree.problems([one, one, { ...extra, to: 'src/a/x.extra.test.ts' }]), [
    'duplicate-source: tests/a/one.test.ts',
    'duplicate-destination: src/a/x.test.ts',
  ])
})

const misplaced = {
  'rule 1 away from its subject': [{ ...one, to: 'src/b/x.test.ts' }, 'rule-1-place'],
  'rule 1 not named for its subject': [{ ...one, to: 'src/a/one.test.ts' }, 'rule-1-place'],
  'rule 1 with two subjects': [
    { ...one, subjects: ['src/a/x.ts', 'src/a/deep/y.ts'], drives: 'd' },
    'rule-1-place',
  ],
  'rule 2 with one subject': [{ ...one, rule: 2, to: 'src/a/one.test.ts' }, 'rule-2-place'],
  'rule 3 in the support directory': [
    {
      ...one,
      rule: 3,
      to: 'tests/support/one.test.ts',
      register: { reason: 'cross-area', areas: ['a', 'b'] },
    },
    'rule-3-place',
  ],
  'rule 2 across areas': [
    { ...one, rule: 2, subjects: ['src/a/x.ts', 'src/b/z.ts'], drives: 'd', to: 'src/one.test.ts' },
    'rule-2-place',
  ],
  'rule 2 outside the closest directory': [
    {
      ...one,
      rule: 2,
      subjects: ['src/a/x.ts', 'src/a/deep/y.ts'],
      drives: 'd',
      to: 'src/a/deep/one.test.ts',
    },
    'rule-2-place',
  ],
  'rule 3 without a register reason': [{ ...one, rule: 3, to: one.from }, 'rule-3-place'],
  'rule 3 with one area': [
    { ...one, rule: 3, to: one.from, register: { reason: 'cross-area', areas: ['a'] } },
    'rule-3-place',
  ],
  'rule 3 nested under tests': [
    {
      ...one,
      rule: 3,
      to: 'tests/a/deep/one.test.ts',
      register: { reason: 'cross-area', areas: ['a', 'b'] },
    },
    'rule-3-place',
  ],
  'rule 3 in a directory named for a tier': [
    {
      ...one,
      rule: 3,
      to: 'tests/pg/one.test.ts',
      register: { reason: 'cross-area', areas: ['a', 'b'] },
    },
    'rule-3-place',
  ],
  'a register reason beside the code': [
    { ...one, register: { reason: 'cross-area', areas: ['a', 'b'] } },
    'register-outside-tests',
  ],
  'a subject that is not a source file': [
    { ...one, subjects: ['src/a/gone.ts'], drives: 'd' },
    'unknown-subject',
  ],
  'a subject the file does not import': [
    { ...one, subjects: ['src/b/z.ts'], to: 'src/b/z.test.ts' },
    'subject-not-imported',
  ],
  'no reason given': [{ ...one, why: '' }, 'missing-why'],
  'a suffix that differs from the kind': [
    { ...one, to: 'src/a/x.integration.test.ts' },
    'kind-suffix',
  ],
  'a kind change for a file that assembles nothing': [
    { ...one, kind: 'integration', to: 'src/a/x.integration.test.ts' },
    'kind-change',
  ],
  'an unknown rule': [{ ...one, rule: 4 }, 'unknown-rule'],
}
for (const [name, [row, rule]] of Object.entries(misplaced)) {
  test('the table refuses ' + name, (t) => {
    assert.deepEqual(rowProblems(t, row), [`${rule}: ${row.from}`])
  })
}

test('a subject counts when imported, re-exported or driven', (t) => {
  assert.deepEqual(rowProblems(t, one, "import { x } from '#/a/index.ts'\nx()\n"), [])
  assert.deepEqual(rowProblems(t, { ...one, drives: 'over HTTP' }, ''), [])
  assert.deepEqual(rowProblems(t, one, ''), ['subject-not-imported: ' + one.from])
})

test('a rule 3 row passes with a valid reason, and may sit in another tests directory', (t) => {
  const register = { reason: 'cross-area', areas: ['a', '.'] }
  const row = { ...one, rule: 3, to: 'tests/app/one.test.ts', register }
  const tree = repository(t)
  assert.deepEqual(tree.problems([row]), [])
  tree.move([row])
  assert.deepEqual(tree.problems([row]), [])
  assert.deepEqual(JSON.parse(tree.read('intake-server/tests/placement.json')), [
    { file: 'tests/app/one.test.ts', ...register, why: 'calls x' },
  ])
  writeFileSync(join(tree.intake, 'tests/placement.json'), '[]\n')
  assert.deepEqual(tree.problems([row]), ['register-differs: tests/placement.json'])
})

test('a unit file that assembles the app becomes integration, even staying under tests', (t) => {
  const source = "import { createServer } from '#/api/server.ts'\ncreateServer()\n"
  const register = { reason: 'cross-area', areas: ['a', 'api'] }
  const row = {
    ...one,
    rule: 3,
    subjects: ['src/api/server.ts'],
    kind: 'integration',
    to: 'tests/a/one.integration.test.ts',
    register,
  }
  assert.deepEqual(rowProblems(t, row, source), [])
  const { kind: _kind, ...unchanged } = { ...row, to: one.from }
  assert.deepEqual(rowProblems(t, unchanged, source), ['kind-change: ' + one.from])
})

test('a file a reader names keeps its name and is never split', (t) => {
  const from = 'tests/a/pinned.integration.test.ts'
  const row = { ...one, from, to: 'src/a/pinned.integration.test.ts' }
  assert.deepEqual(rowProblems(t, row), [])
  assert.deepEqual(rowProblems(t, { ...row, to: 'src/a/x.integration.test.ts' }), [
    'pinned-file: ' + from,
  ])
  const split = [
    {
      cases: ['x'],
      rule: 1,
      subjects: ['src/a/x.ts'],
      kind: 'integration',
      to: 'src/a/x.integration.test.ts',
    },
  ]
  assert.deepEqual(rowProblems(t, { ...row, split }), ['pinned-file: ' + from])
})

test('a moved pinned file is still pinned after the move', (t) => {
  const from = 'tests/a/pinned.integration.test.ts'
  const row = { ...one, from, to: 'src/a/pinned.integration.test.ts' }
  const tree = repository(t, {
    'intake-server/tests/a/one.test.ts': null,
    ['intake-server/' + from]: X,
  })
  tree.move([row])
  assert.equal(
    tree.read('.github/workflows/deep.yml'),
    '- file: src/a/pinned.integration.test.ts\n',
  )
  assert.deepEqual(tree.problems([row]), [])
})

test('a mounted file stays where it is with the vm-mounted reason', (t) => {
  const from = 'tests/agents/vm.functional.test.ts'
  const row = { ...one, from, to: from, rule: 3, register: { reason: 'vm-mounted' } }
  assert.deepEqual(rowProblems(t, row), [])
  assert.deepEqual(rowProblems(t, { ...one, from, to: 'src/a/vm.functional.test.ts' }), [
    'mounted-file: ' + from,
  ])
  const register = { reason: 'cross-area', areas: ['a', 'b'] }
  assert.deepEqual(rowProblems(t, { ...row, register }), ['mounted-file: ' + from])
  assert.deepEqual(rowProblems(t, { ...one, rule: 3, to: one.from, register: row.register }), [
    'mounted-file: ' + one.from,
  ])
})

const parts = [
  {
    cases: ['first'],
    rule: 1,
    subjects: ['src/a/x.ts'],
    kind: 'unit',
    to: 'src/a/x.first.test.ts',
  },
  { cases: ['second'], rule: 1, subjects: ['src/b/z.ts'], kind: 'unit', to: 'src/b/z.test.ts' },
]
const both =
  "import { x } from '#/a/x.ts'\nimport { z } from '#/b/z.ts'\ntest('first', x)\ntest('second', z)\n"

// A file awaiting its split is placed whole, by every subject its parts have.
const whole = {
  ...one,
  rule: 3,
  subjects: ['src/a/x.ts', 'src/b/z.ts'],
  to: one.from,
  register: { reason: 'cross-area', areas: ['a', 'b'] },
  split: parts,
}

test('a split row matches the whole file or every part, never a mix', (t) => {
  const row = whole
  const tree = repository(t, { 'intake-server/tests/a/one.test.ts': both })
  assert.deepEqual(tree.problems([row]), [])
  tree.move([row])
  assert.deepEqual(tree.problems([row]), [])
  const unsplit = join(tree.intake, row.to)
  writeFileSync(join(tree.intake, parts[0].to), "import { x } from '#/a/x.ts'\ntest('first', x)\n")
  // The whole file is still there, so the part is a file with no row.
  assert.deepEqual(tree.problems([row]), ['missing-row: ' + parts[0].to])
  rmSync(unsplit)
  assert.match(tree.problems([row])[0], /^half-moved/)
  writeFileSync(join(tree.intake, parts[1].to), "import { z } from '#/b/z.ts'\ntest('second', z)\n")
  assert.deepEqual(tree.problems([row]), ['register-differs: tests/placement.json'])
  writeFileSync(join(tree.intake, 'tests/placement.json'), '[]\n')
  assert.deepEqual(tree.problems([row]), [])
})

test('a split row is placed by every subject its parts have', (t) => {
  const row = { ...one, split: parts }
  assert.deepEqual(rowProblems(t, row, both), ['split-outside-row: ' + one.from])
})

test('a split part needs known cases, a kind and a valid place', (t) => {
  const withParts = (changed) =>
    rowProblems(t, { ...whole, split: [{ ...parts[0], ...changed }, parts[1]] }, both)
  const label = `${one.from} -> `
  assert.deepEqual(withParts({ cases: ['missing'] }), [`split-part: ${label}${parts[0].to}`])
  assert.deepEqual(withParts({ cases: [] }), [`split-part: ${label}${parts[0].to}`])
  assert.deepEqual(withParts({ to: 'src/b/x.first.test.ts' }), [
    `rule-1-place: ${label}src/b/x.first.test.ts`,
  ])
  assert.deepEqual(withParts({ kind: 'integration' }), [`kind-suffix: ${label}${parts[0].to}`])
})

test('the move recomputes imports and paths, and lists what it cannot', () => {
  const warnings = []
  const code = [
    "import { value } from '../support/value.ts'",
    "import { x } from '../../src/a/x.ts'",
    "import { other } from './other.ts'",
    "const { z } = await import('../../src/b/z.ts')",
    "new URL('../fixtures/a.json', import.meta.url)",
    "join(import.meta.dirname, '../..')",
    'await import(name)',
    'new URL(name, import.meta.url)',
  ].join('\n')
  const moved = rewrite(code, { from: 'tests/a/one.test.ts', to: 'src/a/x.test.ts' }, warnings)
  assert.deepEqual(moved.split('\n').slice(0, 6), [
    "import { value } from '#test/support/value.ts'",
    "import { x } from './x.ts'",
    "import { other } from '../../tests/a/other.ts'",
    "const { z } = await import('#/b/z.ts')",
    "new URL('../../tests/fixtures/a.json', import.meta.url)",
    "join(import.meta.dirname, '../..')",
  ])
  assert.deepEqual(warnings, [
    'tests/a/one.test.ts import(name)',
    'tests/a/one.test.ts new URL(name, import.meta.url)',
  ])
})

test('the move rewrites every reader, with or without the package directory', (t) => {
  const from = 'tests/a/one.test.ts'
  const tree = repository(t, {
    'guide.md': `intake-server/${from} and ${from}, not frontend/${from}`,
    'intake-server/TESTING.md': 'run `one.test.ts`, not `phone.test.ts`',
    'openspec/changes/archive/x/plan.md': from,
    [TABLE]: JSON.stringify([one]),
  })
  tree.move([one])
  assert.equal(tree.read('guide.md'), `intake-server/${one.to} and ${one.to}, not frontend/${from}`)
  assert.equal(tree.read('intake-server/TESTING.md'), 'run `x.test.ts`, not `phone.test.ts`')
  assert.equal(tree.read('openspec/changes/archive/x/plan.md'), from)
  assert.equal(tree.read(TABLE), JSON.stringify([one]))
})

test('the move refuses a table it cannot apply, before touching the tree', (t) => {
  const tree = repository(t, {
    'intake-server/tests/a/two.test.ts': X,
    'intake-server/src/a/taken.test.ts': X,
    'intake-server/tests/agents/vm.functional.test.ts': X,
  })
  const two = { ...one, from: 'tests/a/two.test.ts' }
  assert.throws(() => tree.move([one, one]), /Duplicate source/)
  assert.throws(() => tree.move([one, two]), /Duplicate destination/)
  assert.throws(() => tree.move([{ ...one, to: 'src/../../x.test.ts' }]), /Invalid test path/)
  assert.throws(
    () => tree.move([one, { ...two, to: 'src/a/taken.test.ts' }]),
    /Destination exists: src\/a\/taken.test.ts/,
  )
  const mounted = 'tests/agents/vm.functional.test.ts'
  assert.throws(
    () =>
      tree.move([
        {
          ...one,
          from: mounted,
          to: 'src/a/vm.functional.test.ts',
          register: { reason: 'vm-mounted' },
        },
      ]),
    /mounted file cannot move/,
  )
  assert.ok(existsSync(join(tree.intake, one.from)))
  assert.ok(!existsSync(join(tree.intake, one.to)))
})

test('a file can take the path another file leaves', (t) => {
  const y = "import { y } from '#/a/deep/y.ts'\ny()\n"
  const tree = repository(t, { 'intake-server/src/a/x.test.ts': y })
  const leaving = {
    ...one,
    from: 'src/a/x.test.ts',
    to: 'src/a/deep/y.test.ts',
    subjects: ['src/a/deep/y.ts'],
  }
  assert.deepEqual(tree.problems([one, leaving]), [])
  assert.deepEqual(tree.move([one, leaving]), [])
  assert.equal(tree.read('intake-server/src/a/x.test.ts'), X)
  assert.equal(tree.read('intake-server/src/a/deep/y.test.ts'), y)
  assert.deepEqual(tree.problems([one, leaving]), [])
})

test('a row that keeps its path is left alone', (t) => {
  const tree = repository(t, { 'intake-server/src/a/x.test.ts': X })
  const kept = { ...one, from: 'src/a/x.test.ts' }
  const second = { ...one, to: 'src/a/x.one.test.ts' }
  assert.deepEqual(tree.move([kept, second]), [])
  assert.equal(tree.read('intake-server/src/a/x.test.ts'), X)
  assert.deepEqual(tree.problems([kept, second]), [])
})

// The table records the move as it was made. Tests added, renamed or removed since have no row
// or leave one without its file, and the placement check covers those. Every row whose file is
// still here must still be where the table put it.
test(
  'the moved intake tree matches the reviewed table',
  { skip: !existsSync(join(root, TABLE)) },
  () => {
    const intake = join(root, 'intake-server')
    const rows = JSON.parse(readFileSync(join(root, TABLE), 'utf8'))
    const present = rows.filter((row) => existsSync(join(intake, row.to)))
    const problems = checkTable(present).filter((problem) => !problem.startsWith('missing-row: '))
    assert.deepEqual(problems, [])
    assert.deepEqual(
      rows
        .filter((row) => row.from !== row.to && existsSync(join(intake, row.from)))
        .map((row) => row.from),
      ['src/agents/shared-vm-raw-output.functional.test.ts'],
      'only the one path a row both leaves and takes may still exist',
    )
    assert.ok(present.length > rows.length - 20, 'most rows should still name a file')
  },
)
