'use strict'

const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const test = require('node:test')

const { checkKnownIssues, readTracked } = require('../known-issues/check.cjs')
const { formatRegister } = require('../known-issues/list.cjs')
const { parseRegister, readRegister } = require('../known-issues/register.cjs')

const ROOT = resolve(__dirname, '../..')

// Built at runtime so the repository scan does not read this file's test data as live TODOs.
function todo(id) {
  return ['TODO', `(${id})`].join('')
}

/** An entry file; a `null` status or priority leaves that field out. */
function entry(name, { title = 'An issue', status = 'Open', priority = 'Medium' } = {}) {
  const header = []
  if (status !== null) {
    header.push(`- **Status:** ${status}`)
  }
  if (priority !== null) {
    header.push(`- **Priority:** ${priority}`)
  }
  return { name, text: [`# ${title}`, '', ...header, '- **Area:** somewhere', ''].join('\n') }
}

const register = [
  entry('KI-001.md', { title: 'Open one', priority: 'High' }),
  entry('KI-002.md', { title: 'Fixed one', status: 'Fixed' }),
  entry('KI-003.md', { title: 'Planned one', status: 'Planned (openspec/changes/example)' }),
  entry('KI-004.md', {
    title: 'Declined one',
    status: "Won't fix — not worth it",
    priority: 'Low',
  }),
]

test('a well-formed register with TODOs naming open or planned entries passes', () => {
  const files = [{ path: 'a.ts', text: `// ${todo('KI-001')}: wrong\n// ${todo('KI-003')}: later` }]

  assert.deepEqual(checkKnownIssues(register, files), [])
})

test('a TODO naming a missing or closed entry fails with its location', () => {
  const text = ['x', todo('KI-002'), todo('KI-004'), todo('KI-009')].join('\n')

  assert.deepEqual(checkKnownIssues(register, [{ path: 'a.ts', text }]), [
    `a.ts:2: ${todo('KI-002')} names an entry marked Fixed`,
    `a.ts:3: ${todo('KI-004')} names an entry marked Won't fix`,
    `a.ts:4: ${todo('KI-009')} names no entry in docs/known-issues`,
  ])
})

test('a file not named KI-<three or more digits>.md fails', () => {
  const files = [
    ...register,
    entry('README.md'),
    entry('ki-005.md'),
    entry('KI-05.md'),
    entry('KI-0005.md'),
    entry('KI-000.md'),
    entry('KI-005.txt'),
  ]

  assert.deepEqual(parseRegister(files).problems, [
    'docs/known-issues/README.md: not named KI-<three or more digits>.md',
    'docs/known-issues/ki-005.md: not named KI-<three or more digits>.md',
    'docs/known-issues/KI-05.md: not named KI-<three or more digits>.md',
    'docs/known-issues/KI-0005.md: should be named KI-005.md',
    'docs/known-issues/KI-000.md: should be named KI-001.md',
    'docs/known-issues/KI-005.txt: not named KI-<three or more digits>.md',
  ])
})

test('IDs of four or more digits are accepted', () => {
  const files = Array.from({ length: 1000 }, (_, index) => {
    const number = String(index + 1).padStart(3, '0')
    return entry(`KI-${number}.md`)
  })

  assert.deepEqual(parseRegister(files).problems, [])
})

test('a missing, repeated or invalid header field fails', () => {
  const files = [
    entry('KI-001.md', { status: null }),
    entry('KI-002.md', { priority: null }),
    entry('KI-003.md', { status: 'Open-ish' }),
    entry('KI-004.md', { status: 'Closed' }),
    entry('KI-005.md', { priority: 'Urgent' }),
    entry('KI-006.md', { priority: 'High (mostly)' }),
    {
      name: 'KI-007.md',
      text: '# Twice\n\n- **Status:** Open\n- **Status:** Fixed\n- **Priority:** Low\n',
    },
    // A field after the header's blank line is body text, not the header.
    { name: 'KI-008.md', text: '# Late\n\n- **Status:** Open\n\n- **Priority:** Low\n' },
    { name: 'KI-009.md', text: 'No title\n\n- **Status:** Open\n- **Priority:** Low\n' },
  ]

  assert.deepEqual(parseRegister(files).problems, [
    'docs/known-issues/KI-001.md: has no Status in its header',
    'docs/known-issues/KI-002.md: has no Priority in its header',
    'docs/known-issues/KI-003.md: has no valid Status',
    'docs/known-issues/KI-004.md: has no valid Status',
    'docs/known-issues/KI-005.md: has no valid Priority',
    'docs/known-issues/KI-006.md: has no valid Priority',
    'docs/known-issues/KI-007.md: has more than one Status in its header',
    'docs/known-issues/KI-008.md: has no Priority in its header',
    'docs/known-issues/KI-009.md: does not start with a "# " title and a blank line',
  ])
})

test('a gap in the IDs fails', () => {
  const files = [entry('KI-002.md'), entry('KI-003.md'), entry('KI-006.md')]

  assert.deepEqual(parseRegister(files).problems, [
    'docs/known-issues: KI-001 is missing; IDs run from KI-001 with no gaps',
    'docs/known-issues: KI-004 is missing; IDs run from KI-001 with no gaps',
    'docs/known-issues: KI-005 is missing; IDs run from KI-001 with no gaps',
  ])
})

test('the list groups entries by priority, then ID, and can keep only open ones', () => {
  const files = [...register, entry('KI-005.md', { title: 'Second high', priority: 'High' })]
  const { entries } = parseRegister(files)

  assert.equal(
    formatRegister(entries),
    [
      'High',
      '  KI-001  Open       Open one',
      '  KI-005  Open       Second high',
      '',
      'Medium',
      '  KI-002  Fixed      Fixed one',
      '  KI-003  Planned    Planned one',
      '',
      'Low',
      "  KI-004  Won't fix  Declined one",
      '',
    ].join('\n'),
  )
  assert.equal(
    formatRegister(entries, { open: true, priority: 'Medium' }),
    'Medium\n  KI-003  Planned    Planned one\n',
  )
  assert.equal(formatRegister(entries, { priority: 'Critical' }), 'No entries.\n')
})

test('the repository register and its TODOs agree', () => {
  const script = resolve(ROOT, 'tooling/known-issues/check.cjs')
  const run = spawnSync(process.execPath, [script], { encoding: 'utf8' })

  assert.equal(run.status, 0, run.stderr)
})

test('the list command prints every repository entry', () => {
  const script = resolve(ROOT, 'tooling/known-issues/list.cjs')
  const run = spawnSync(process.execPath, [script], { encoding: 'utf8' })
  const listed = [...run.stdout.matchAll(/^ {2}(KI-\d{3,}) /gm)].map((match) => match[1]).sort()
  const files = readRegister(ROOT).map(({ name }) => name.replace(/\.md$/, ''))

  assert.equal(run.status, 0, run.stderr)
  assert.ok(files.length > 0)
  assert.deepEqual(listed, files.sort())
})

test('the register skips files git ignores and tracked entries deleted from the working tree', () => {
  const root = mkdtempSync(join(tmpdir(), 'known-issues-'))
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  try {
    git('init', '-q')
    mkdirSync(join(root, 'docs/known-issues'), { recursive: true })
    writeFileSync(join(root, '.gitignore'), '.DS_Store\n')
    for (const name of ['KI-001.md', 'KI-002.md', '.DS_Store']) {
      writeFileSync(join(root, 'docs/known-issues', name), entry(name).text)
    }
    git('add', 'docs/known-issues/KI-002.md')
    rmSync(join(root, 'docs/known-issues/KI-002.md'))

    assert.deepEqual(
      readRegister(root).map(({ name }) => name),
      ['KI-001.md'],
    )
  } finally {
    rmSync(root, { recursive: true })
  }
})

test('the list command refuses an unknown priority', () => {
  const script = resolve(ROOT, 'tooling/known-issues/list.cjs')
  const run = spawnSync(process.execPath, [script, '--priority', 'Urgent'], { encoding: 'utf8' })

  assert.equal(run.status, 2)
  assert.match(run.stderr, /--priority must be one of Critical, High, Medium, Low/)
})

test('a tracked file missing from the working tree is skipped, but an unreadable one fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'known-issues-'))
  try {
    writeFileSync(join(root, 'kept.ts'), 'kept')
    writeFileSync(join(root, 'locked.ts'), 'unseen')
    assert.deepEqual(readTracked(root, ['kept.ts', 'deleted.ts']), [
      { path: 'kept.ts', text: 'kept' },
    ])
    chmodSync(join(root, 'locked.ts'), 0o000)
    assert.throws(() => readTracked(root, ['locked.ts']), /cannot read locked\.ts/)
  } finally {
    chmodSync(join(root, 'locked.ts'), 0o600)
    rmSync(root, { recursive: true })
  }
})
