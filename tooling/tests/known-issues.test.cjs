'use strict'

const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { chmodSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const test = require('node:test')

const { checkKnownIssues, readTracked } = require('../known-issues/check.cjs')

const register = `# Known issues

#### KI-001 — Open one

- **Status:** Open

#### KI-002 — Fixed one

- **Status:** Fixed

#### KI-003 — Planned one

- **Status:** Planned
`

// TODO(KI-028): the repository scan reads this file's fixture TODOs as live, so closing KI-001 fails it.
test('a TODO naming an open or planned entry passes', () => {
  const files = [{ path: 'a.ts', text: '// TODO(KI-001): wrong\n// TODO(KI-003): later' }]

  assert.deepEqual(checkKnownIssues(register, files), [])
})

test('a TODO naming a missing or closed entry fails with its location', () => {
  const files = [{ path: 'a.ts', text: 'x\n// TODO(KI-002): done\n// TODO(KI-009): unknown' }]

  assert.deepEqual(checkKnownIssues(register, files), [
    'a.ts:2: TODO(KI-002) names an entry marked Fixed',
    'a.ts:3: TODO(KI-009) names no entry in docs/KNOWN_ISSUES.md',
  ])
})

test('an entry listed twice or without a valid status fails', () => {
  const broken = `${register}
#### KI-001 — Again

- **Status:** Open

#### KI-004 — No status

#### KI-005 — A status that only starts like a valid one

- **Status:** Open-ish

#### KI-006 — A status with details

- **Status:** Planned (openspec/changes/example)
`

  assert.deepEqual(checkKnownIssues(broken, []), [
    'docs/KNOWN_ISSUES.md: KI-001 is listed twice',
    'docs/KNOWN_ISSUES.md: KI-004 has no valid status',
    'docs/KNOWN_ISSUES.md: KI-005 has no valid status',
  ])
})

test('the repository register and its TODOs agree', () => {
  const script = resolve(__dirname, '../known-issues/check.cjs')
  const run = spawnSync(process.execPath, [script], { encoding: 'utf8' })

  assert.equal(run.status, 0, run.stderr)
})

test('a tracked file missing from the working tree is skipped, but an unreadable one fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'known-issues-'))
  try {
    writeFileSync(join(root, 'kept.ts'), '// TODO(KI-001): kept')
    writeFileSync(join(root, 'locked.ts'), '// TODO(KI-009): unseen')
    assert.deepEqual(readTracked(root, ['kept.ts', 'deleted.ts']), [
      { path: 'kept.ts', text: '// TODO(KI-001): kept' },
    ])
    chmodSync(join(root, 'locked.ts'), 0o000)
    assert.throws(() => readTracked(root, ['locked.ts']), /cannot read locked\.ts/)
  } finally {
    chmodSync(join(root, 'locked.ts'), 0o600)
    rmSync(root, { recursive: true })
  }
})
