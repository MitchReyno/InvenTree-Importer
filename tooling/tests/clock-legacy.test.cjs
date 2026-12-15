'use strict'

const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { dirname, join, resolve } = require('node:path')
const { test } = require('node:test')
const {
  compare,
  disableFailures,
  installFailures,
  main,
  ownershipFailures,
  staleFailures,
} = require('../clock/legacy-shrinks.cjs')

const ROOT = resolve(__dirname, '../..')
const READS = 'export const stamp = () => Date.now()\n'
// Long enough that git still sees a rename when the file moves.
const LONG_READS = `${'// A file that reads the time.\n'.repeat(12)}${READS}`

/** How many reports the clock's read rules give each repository path under `root`. */
async function lintReads(root, files) {
  const { ESLint } = await import('eslint')
  const { default: tseslint } = await import('typescript-eslint')
  const { readRules } = await import('../eslint/clock.mjs')
  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: [
      { files: ['**/*.ts'], languageOptions: { parser: tseslint.parser }, rules: readRules },
    ],
  })
  const counts = new Map()
  for (const result of files.length ? await eslint.lintFiles(files) : []) {
    const file = result.filePath.slice(root.length + 1).replaceAll('\\', '/')
    assert.equal(result.fatalErrorCount, 0, `${file} did not parse`)
    counts.set(file, result.messages.length)
  }
  return counts
}

function repository(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'invimport-clock-legacy-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  const write = (file, text) => {
    mkdirSync(dirname(join(cwd, file)), { recursive: true })
    writeFileSync(join(cwd, file), text)
  }
  const list = (legacy, realTime = []) =>
    write('intake-server/clock-rule.json', JSON.stringify({ entryPoints: [], legacy, realTime }))
  const commit = (message) => {
    git('add', '-A')
    git('commit', '--quiet', '-m', message)
    return git('rev-parse', 'HEAD')
  }
  git('init', '--quiet')
  git('config', 'user.name', 'Clock list test')
  git('config', 'user.email', 'clock-list-test@example.invalid')
  return { cwd, write, list, commit, stage: () => git('add', '-A') }
}

function quiet(t) {
  t.mock.method(console, 'log', () => undefined)
}

test('a list may lose paths and may not gain one', () => {
  const check = (baseLegacy, headLegacy, renamedFrom = new Map()) =>
    compare({ baseLegacy, headLegacy, renamedFrom, existsAtBase: () => true })

  assert.deepEqual(check(['src/a.ts', 'src/b.ts'], ['src/a.ts', 'src/b.ts']), [])
  assert.deepEqual(check(['src/a.ts', 'src/b.ts'], ['src/b.ts']), [])
  assert.deepEqual(check(['src/a.ts'], ['src/a.ts', 'src/c.ts']), [
    'legacy src/c.ts: not listed at the base commit',
  ])
})

test('a renamed file takes its old entry once', () => {
  const check = (headLegacy, renamedFrom) =>
    compare({ baseLegacy: ['src/a.ts'], headLegacy, renamedFrom, existsAtBase: () => true })

  assert.deepEqual(check(['src/moved.ts'], new Map([['src/moved.ts', 'src/a.ts']])), [])
  // The old path is gone and nothing says the new file came from it.
  assert.deepEqual(check(['src/other.ts'], new Map()), [
    'legacy src/other.ts: not listed at the base commit',
  ])
  // Renamed from a file that was never listed.
  assert.deepEqual(check(['src/moved.ts'], new Map([['src/moved.ts', 'src/z.ts']])), [
    'legacy src/moved.ts: not listed at the base commit',
  ])
  // Two new paths cannot both claim one old entry, and a kept entry cannot be claimed at all.
  const twice = new Map([
    ['src/one.ts', 'src/a.ts'],
    ['src/two.ts', 'src/a.ts'],
  ])
  assert.deepEqual(check(['src/one.ts', 'src/two.ts'], twice), [
    'legacy src/two.ts: not listed at the base commit',
  ])
  assert.deepEqual(check(['src/a.ts', 'src/one.ts'], twice), [
    'legacy src/one.ts: not listed at the base commit',
  ])
})

test('with no list at the base, a path must already be a file there', () => {
  const failures = compare({
    baseLegacy: null,
    headLegacy: ['src/old.ts', 'src/new.ts'],
    renamedFrom: new Map(),
    existsAtBase: (file) => file === 'src/old.ts',
  })

  assert.deepEqual(failures, ['legacy src/new.ts: not a file at the base commit'])
})

test('the shrink check reads its base and renames from git', (t) => {
  quiet(t)
  const { cwd, write, list, commit, stage } = repository(t)
  write('intake-server/src/a.ts', LONG_READS)
  write('intake-server/src/b.ts', READS)
  const withoutList = commit('sources')
  list(['src/a.ts'])
  const withList = commit('list')

  // The first list: both files were at the base; a file this change adds was not.
  list(['src/a.ts', 'src/b.ts'])
  assert.equal(main([withoutList], cwd), 0)
  write('intake-server/src/c.ts', READS)
  list(['src/a.ts', 'src/c.ts'])
  assert.equal(main([withoutList], cwd), 1)

  // Against a base with a list: the same list and a shorter one pass, a new path fails.
  list(['src/a.ts'])
  assert.equal(main([withList], cwd), 0)
  list([])
  assert.equal(main([withList], cwd), 0)
  list(['src/a.ts', 'src/b.ts'])
  assert.equal(main([withList], cwd), 1)

  // A moved file keeps its place; an unrelated new file beside a deleted one does not.
  renameSync(join(cwd, 'intake-server/src/a.ts'), join(cwd, 'intake-server/src/moved.ts'))
  list(['src/moved.ts'])
  // Git reports a rename only for a file it tracks, as a pull request's checkout always has.
  stage()
  assert.equal(main([withList], cwd), 0)
  list(['src/c.ts'])
  assert.equal(main([withList], cwd), 1)

  assert.throws(() => main(['not-a-sha'], cwd), /not a commit SHA/)
})

test('a listed file must exist and still read time', async (t) => {
  const { cwd, write } = repository(t)
  write('intake-server/src/reads.ts', READS)
  write('intake-server/src/converted.ts', 'export const stamp = (clock) => clock.epochMs()\n')

  const failures = await staleFailures(
    cwd,
    ['src/reads.ts', 'src/converted.ts', 'src/gone.ts'],
    (files) => lintReads(cwd, files),
  )

  assert.deepEqual(failures, [
    'legacy src/gone.ts: no such file',
    'legacy src/converted.ts: reads no time directly; remove it from the list',
  ])
})

test('an entry point installs the clock in its first import', (t) => {
  const { cwd, write } = repository(t)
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
  const { cwd, write } = repository(t)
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
  const { cwd, write } = repository(t)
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

test('the checked-in list is not stale, every disable is counted, and only entry points install, first', async () => {
  const { readRuleFile } = await import('../eslint/clock.mjs')
  const rule = readRuleFile(ROOT)

  assert.deepEqual(await staleFailures(ROOT, rule.legacy, (files) => lintReads(ROOT, files)), [])
  assert.deepEqual(disableFailures(ROOT, rule.realTime), [])
  const entryPoints = [...rule.entryPoints, ...rule.testEntryPoints]
  assert.deepEqual(installFailures(ROOT, entryPoints), [])
  assert.deepEqual(ownershipFailures(ROOT, entryPoints), [])
  assert.deepEqual(
    rule.legacy.filter((file, index) => rule.legacy.indexOf(file) !== index),
    [],
  )
})
