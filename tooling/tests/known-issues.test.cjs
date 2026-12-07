'use strict'

const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { resolve } = require('node:path')
const test = require('node:test')

const { checkKnownIssues } = require('../known-issues/check.cjs')

const register = `# Known issues

#### KI-001 — Open one

- **Status:** Open

#### KI-002 — Fixed one

- **Status:** Fixed

#### KI-003 — Planned one

- **Status:** Planned
`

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
`

  assert.deepEqual(checkKnownIssues(broken, []), [
    'docs/KNOWN_ISSUES.md: KI-001 is listed twice',
    'docs/KNOWN_ISSUES.md: KI-004 has no valid status',
  ])
})

test('the repository register and its TODOs agree', () => {
  const script = resolve(__dirname, '../known-issues/check.cjs')
  const run = spawnSync(process.execPath, [script], { encoding: 'utf8' })

  assert.equal(run.status, 0, run.stderr)
})
