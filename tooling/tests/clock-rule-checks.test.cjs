'use strict'

const assert = require('node:assert/strict')
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { dirname, join, resolve } = require('node:path')
const { test } = require('node:test')
const { disableFailures, installFailures, ownershipFailures } = require('../clock/rule-checks.cjs')

const ROOT = resolve(__dirname, '../..')

function tree(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'invimport-clock-rule-checks-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const write = (file, text) => {
    mkdirSync(dirname(join(cwd, file)), { recursive: true })
    writeFileSync(join(cwd, file), text)
  }
  return { cwd, write }
}

test('an entry point installs the clock in its first import', (t) => {
  const { cwd, write } = tree(t)
  const other = "import { start } from './start.ts'\n"
  write('intake-server/src/main.ts', `// The web process.\nimport '#/time/install.ts'\n${other}`)
  write('intake-server/src/media/gc-main.ts', `import '../time/install.ts'\n${other}`)
  write('intake-server/src/late-main.ts', `${other}import '#/time/install.ts'\n`)
  write('intake-server/src/bare-main.ts', other)
  write('intake-server/src/other-main.ts', "import '#/overtime/install.ts'\n")
  write(
    'intake-server/src/inline-main.ts',
    "console.log('starting'); import './start.ts'\nimport '#/time/install.ts'\n",
  )
  write('intake-server/src/commented-main.ts', `/*\nimport '#/time/install.ts'\n*/\n${other}`)
  write('intake-server/src/lined-main.ts', `// import '#/time/install.ts'\n${other}`)
  write('intake-server/src/nested-main.ts', "import './other/time/install.ts'\n")
  write(
    'intake-server/src/exporting-main.ts',
    "export { start } from './start.ts'\nimport '#/time/install.ts'\n",
  )

  const failures = installFailures(cwd, [
    'src/main.ts',
    'src/media/gc-main.ts',
    'src/late-main.ts',
    'src/bare-main.ts',
    'src/other-main.ts',
    'src/inline-main.ts',
    'src/commented-main.ts',
    'src/lined-main.ts',
    'src/nested-main.ts',
    'src/exporting-main.ts',
    'src/gone-main.ts',
  ])

  assert.deepEqual(failures, [
    "entry point src/late-main.ts: its first import must be '#/time/install.ts'",
    "entry point src/bare-main.ts: its first import must be '#/time/install.ts'",
    "entry point src/other-main.ts: its first import must be '#/time/install.ts'",
    "entry point src/inline-main.ts: its first import must be '#/time/install.ts'",
    "entry point src/commented-main.ts: its first import must be '#/time/install.ts'",
    "entry point src/lined-main.ts: its first import must be '#/time/install.ts'",
    "entry point src/nested-main.ts: its first import must be '#/time/install.ts'",
    "entry point src/exporting-main.ts: its first import must be '#/time/install.ts'",
    'entry point src/gone-main.ts: no such file',
  ])
})

test('only entry points and the test helpers name the installer', (t) => {
  const { cwd, write } = tree(t)
  const install = "import '#/time/install.ts'\n"
  write('intake-server/src/time/clock.ts', 'export function installClock() {}\n')
  write('intake-server/src/time/install.ts', "import { installClock } from './clock.ts'\n")
  write('intake-server/src/time/clock.test.ts', "import { installClock } from './clock.ts'\n")
  write('intake-server/src/time/other.test.ts', "await import('./install.ts')\n")
  write('intake-server/src/main.ts', install)
  write('intake-server/src/library.ts', "import { clock } from '#/time/clock.ts'\n")
  write(
    'intake-server/src/agents/child.ts',
    "const { installClock, systemClock } = await import('#/time/clock.ts')\n",
  )
  write(
    'intake-server/src/agents/loads.ts',
    "export const load = () => import('../time/install.ts')\n",
  )
  write(
    'intake-server/src/agents/renamed.ts',
    "export { installClock as set } from '#/time/clock.ts'\n",
  )
  write('intake-server/src/setup/steps.ts', "import './install.ts'\n")
  write('intake-server/src/agents/again.ts', "import '../time/install.ts?again'\n")
  write(
    'intake-server/tests/support/clocks.ts',
    "import * as time from '../../src/time/clock.ts'\ntime.installClock\n",
  )
  write('intake-server/tests/support/workers/worker.ts', install)
  write('intake-server/tests/support/processing.ts', install)
  write(
    'intake-server/tests/support/reexport.ts',
    "export { installClock } from '#/time/clock.ts'\n",
  )
  write('intake-server/tests/app/some.test.ts', install)

  const entryPoints = ['src/main.ts', 'tests/support/workers/worker.ts']
  assert.deepEqual(ownershipFailures(cwd, entryPoints), [
    'src/agents/again.ts: only an entry point may load time/install.ts',
    'src/agents/child.ts: only src/time and tests/support/clocks.ts may name installClock',
    'src/agents/loads.ts: only an entry point may load time/install.ts',
    'src/agents/renamed.ts: only src/time and tests/support/clocks.ts may name installClock',
    'src/time/other.test.ts: only an entry point may load time/install.ts',
    'tests/app/some.test.ts: only an entry point may load time/install.ts',
    'tests/support/processing.ts: only an entry point may load time/install.ts',
    'tests/support/reexport.ts: only src/time and tests/support/clocks.ts may name installClock',
  ])
})

test('a disable comment for the clock rules needs a realTime entry that counts it', (t) => {
  const { cwd, write } = tree(t)
  const disabled = [
    '// eslint-disable-next-line no-restricted-properties -- real time: measures real work',
    'export const started = () => performance.now()',
    '',
  ].join('\n')
  write('intake-server/src/slicer.ts', disabled)
  write('intake-server/src/other.ts', '// eslint-disable-next-line no-console -- a script\n')
  write('intake-server/src/slicer.test.ts', disabled)
  const entry = (reads, reason = 'measures real work') => ({ file: 'src/slicer.ts', reads, reason })

  assert.deepEqual(disableFailures(cwd, [entry(1)]), [])
  assert.deepEqual(disableFailures(cwd, []), [
    'intake-server/src/slicer.ts: 1 disable comment(s) with no realTime entry',
  ])
  assert.deepEqual(disableFailures(cwd, [entry(2)]), [
    'intake-server/src/slicer.ts: 1 disable comment(s), realTime says 2',
  ])
  assert.deepEqual(disableFailures(cwd, [entry(1, '')]), [
    'intake-server/src/slicer.ts: realTime entry has no reason',
  ])
  assert.deepEqual(
    disableFailures(cwd, [entry(1), { file: 'src/none.ts', reads: 1, reason: 'r' }]),
    ['intake-server/src/none.ts: realTime says 1, found none'],
  )

  // The rule that refuses the real clock's import is counted as the read rules are.
  write(
    'intake-server/src/imports.ts',
    "// eslint-disable-next-line no-restricted-imports\nimport { systemClock } from './time/clock.ts'\n",
  )
  assert.deepEqual(disableFailures(cwd, [entry(1)]), [
    'intake-server/src/imports.ts: a disable comment for the clock rules needs "-- real time: <reason>"',
    'intake-server/src/imports.ts: 1 disable comment(s) with no realTime entry',
  ])
  rmSync(join(cwd, 'intake-server/src/imports.ts'))
  // A comment that names no rule disables the clock's rules too, and needs the same reason.
  write('intake-server/src/blanket.ts', '/* eslint-disable */\nexport const now = Date.now()\n')
  assert.deepEqual(disableFailures(cwd, [entry(1)]), [
    'intake-server/src/blanket.ts: a disable comment for the clock rules needs "-- real time: <reason>"',
    'intake-server/src/blanket.ts: 1 disable comment(s) with no realTime entry',
  ])
})

test('in the checked-in tree every disable is counted, and only entry points install, first', async () => {
  const { readRuleFile } = await import('../eslint/clock.mjs')
  const rule = readRuleFile(ROOT)

  assert.deepEqual(disableFailures(ROOT, rule.realTime), [])
  const entryPoints = [...rule.entryPoints, ...rule.testEntryPoints]
  assert.deepEqual(installFailures(ROOT, entryPoints), [])
  assert.deepEqual(ownershipFailures(ROOT, entryPoints), [])
})
