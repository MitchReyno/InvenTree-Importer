'use strict'

const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { dirname, join, resolve } = require('node:path')
const { test } = require('node:test')
const { ESLint } = require('eslint')
const tseslint = require('typescript-eslint')
const {
  compare,
  main,
  socketTimeoutFailures,
  staleFailures,
  timerDisableFailures,
} = require('../clock/timer-legacy-shrinks.cjs')

const ROOT = resolve(__dirname, '../..')

function tree(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'invimport-clock-timer-legacy-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const write = (file, text) => {
    mkdirSync(dirname(join(cwd, file)), { recursive: true })
    writeFileSync(join(cwd, file), text)
  }
  return { cwd, write }
}

function repo(t) {
  const { cwd, write } = tree(t)
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  git('init', '--quiet')
  git('config', 'user.name', 'Timer Legacy Test')
  git('config', 'user.email', 'timer-legacy-test@example.invalid')
  const commit = (message) => {
    git('add', '-A')
    git('commit', '--quiet', '-m', message)
    return git('rev-parse', 'HEAD')
  }
  return { cwd, write, git, commit }
}

test('seeding legacyTimers against a base without the key requires every listed file to exist at base', (t) => {
  const { cwd, write, commit } = repo(t)
  write('intake-server/clock-rule.json', JSON.stringify({ entryPoints: [], realTime: [] }))
  write('intake-server/src/existing.ts', 'export const t = setTimeout(() => {}, 10)\n')
  const base = commit('base without legacyTimers')

  write(
    'intake-server/clock-rule.json',
    JSON.stringify({
      entryPoints: [],
      realTime: [],
      legacyTimers: ['src/existing.ts'],
    }),
  )
  assert.equal(main([base], cwd), 0)

  write('intake-server/src/brand-new.ts', 'export const t = setTimeout(() => {}, 10)\n')
  write(
    'intake-server/clock-rule.json',
    JSON.stringify({
      entryPoints: [],
      realTime: [],
      legacyTimers: ['src/existing.ts', 'src/brand-new.ts'],
    }),
  )
  assert.equal(main([base], cwd), 1)
})

test('legacyTimers may only shrink or rename once against base', (t) => {
  const { cwd, write, git, commit } = repo(t)
  write('intake-server/src/a.ts', 'export const a = setTimeout(() => {}, 10)\n')
  write('intake-server/src/b.ts', 'export const b = setTimeout(() => {}, 10)\n')
  write('intake-server/src/c.ts', 'export const c = 1\n')
  write('intake-server/clock-rule.json', JSON.stringify({ legacyTimers: ['src/a.ts', 'src/b.ts'] }))
  const base = commit('base with legacyTimers')

  // Shrinking passes.
  write('intake-server/clock-rule.json', JSON.stringify({ legacyTimers: ['src/a.ts'] }))
  assert.equal(main([base], cwd), 0)

  // Adding an unlisted file fails.
  write(
    'intake-server/clock-rule.json',
    JSON.stringify({ legacyTimers: ['src/a.ts', 'src/b.ts', 'src/c.ts'] }),
  )
  assert.equal(main([base], cwd), 1)

  // Renaming a listed file passes once.
  git('mv', 'intake-server/src/b.ts', 'intake-server/src/b-moved.ts')
  write(
    'intake-server/clock-rule.json',
    JSON.stringify({ legacyTimers: ['src/a.ts', 'src/b-moved.ts'] }),
  )
  assert.equal(main([base], cwd), 0)

  // Keeping both old and renamed paths fails.
  assert.deepEqual(
    compare({
      baseLegacyTimers: ['src/a.ts', 'src/b.ts'],
      headLegacyTimers: ['src/a.ts', 'src/b.ts', 'src/b-moved.ts'],
      renamedFrom: new Map([['src/b-moved.ts', 'src/b.ts']]),
      existsAtBase: () => true,
    }),
    ['legacyTimers src/b-moved.ts: not listed at the base commit'],
  )
})

test('staleFailures refuses missing files and files with zero direct timer reports', async (t) => {
  const { cwd, write } = tree(t)
  write('intake-server/src/active.ts', 'export const t = setTimeout(() => {}, 10)\n')
  write('intake-server/src/clean.ts', 'export const x = 1\n')

  const failures = await staleFailures(
    cwd,
    ['src/active.ts', 'src/clean.ts', 'src/missing.ts'],
    async (files) => new Map(files.map((file) => [file, file.endsWith('active.ts') ? 1 : 0])),
  )
  assert.deepEqual(failures, [
    'legacyTimers src/missing.ts: no such file',
    'legacyTimers src/clean.ts: schedules no timer directly; remove it from the list',
  ])
})

test('timerDisableFailures counts clock/no-direct-timers and blanket disables with -- real time timer:', (t) => {
  const { cwd, write } = tree(t)
  const valid = [
    '// eslint-disable-next-line clock/no-direct-timers -- real time timer: native pool handle',
    'export const t = setTimeout(() => {}, 10)',
    '',
  ].join('\n')
  write('intake-server/src/pool.ts', valid)
  // A BI-055 read disable is disjoint and must not be counted as a timer disable.
  write(
    'intake-server/src/slicer.ts',
    '// eslint-disable-next-line no-restricted-properties -- real time: measures real work\nexport const n = performance.now()\n',
  )
  write('intake-server/src/pool.test.ts', valid)

  const entry = (timers, reason = 'native pool handle') => ({
    file: 'src/pool.ts',
    timers,
    reason,
  })
  assert.deepEqual(timerDisableFailures(cwd, [entry(1)]), [])
  assert.deepEqual(timerDisableFailures(cwd, []), [
    'intake-server/src/pool.ts: 1 timer disable comment(s) with no realTimeTimers entry',
  ])
  assert.deepEqual(timerDisableFailures(cwd, [entry(2)]), [
    'intake-server/src/pool.ts: 1 timer disable comment(s), realTimeTimers says 2',
  ])
  assert.deepEqual(timerDisableFailures(cwd, [entry(1, '')]), [
    'intake-server/src/pool.ts: realTimeTimers entry has no reason',
  ])
  assert.deepEqual(
    timerDisableFailures(cwd, [entry(1), { file: 'src/none.ts', timers: 1, reason: 'r' }]),
    ['intake-server/src/none.ts: realTimeTimers says 1, found none'],
  )

  // Using the BI-055 `-- real time:` tag for a timer disable is rejected.
  write(
    'intake-server/src/wrong-tag.ts',
    '// eslint-disable-next-line clock/no-direct-timers -- real time: wrong tag\nexport const t = setTimeout(() => {}, 10)\n',
  )
  assert.deepEqual(timerDisableFailures(cwd, [entry(1)]), [
    'intake-server/src/wrong-tag.ts: a disable comment for clock/no-direct-timers needs "-- real time timer: <reason>"',
    'intake-server/src/wrong-tag.ts: 1 timer disable comment(s) with no realTimeTimers entry',
  ])
  rmSync(join(cwd, 'intake-server/src/wrong-tag.ts'))

  // A bare blanket disable is also refused.
  write(
    'intake-server/src/blanket.ts',
    '/* eslint-disable */\nexport const t = setTimeout(() => {}, 10)\n',
  )
  assert.deepEqual(timerDisableFailures(cwd, [entry(1)]), [
    'intake-server/src/blanket.ts: only "eslint-disable-next-line clock/no-direct-timers -- real time timer: <reason>" is allowed',
  ])
  rmSync(join(cwd, 'intake-server/src/blanket.ts'))

  // A file-wide disable for clock/no-direct-timers is refused even with a reason.
  write(
    'intake-server/src/file-wide.ts',
    '/* eslint-disable clock/no-direct-timers -- real time timer: pool handle */\nexport const a = setTimeout(() => {}, 10)\nexport const b = setTimeout(() => {}, 10)\n',
  )
  assert.deepEqual(timerDisableFailures(cwd, [entry(1)]), [
    'intake-server/src/file-wide.ts: only "eslint-disable-next-line clock/no-direct-timers -- real time timer: <reason>" is allowed',
  ])
  rmSync(join(cwd, 'intake-server/src/file-wide.ts'))

  // Quoted rule IDs in file-wide disables are refused just like unquoted ones.
  write(
    'intake-server/src/quoted-disable.ts',
    '/* eslint-disable "clock/no-direct-timers" */\nexport const a = setTimeout(() => {}, 10)\n',
  )
  assert.deepEqual(timerDisableFailures(cwd, [entry(1)]), [
    'intake-server/src/quoted-disable.ts: only "eslint-disable-next-line clock/no-direct-timers -- real time timer: <reason>" is allowed',
  ])
  rmSync(join(cwd, 'intake-server/src/quoted-disable.ts'))

  // An inline rule override after an interpolated template literal is still caught, while
  // directive-like text inside a template literal is ignored.
  write(
    'intake-server/src/template-text.ts',
    'export const doc = `row ${1} /* eslint-disable clock/no-direct-timers */`\n',
  )
  assert.deepEqual(timerDisableFailures(cwd, [entry(1)]), [])
  rmSync(join(cwd, 'intake-server/src/template-text.ts'))

  // Directives immediately after punctuation (`{`, `(`) are caught via the ESLint parser's comments.
  write(
    'intake-server/src/after-brace.ts',
    'export function f() { /* eslint-disable clock/no-direct-timers */ return setTimeout(() => {}, 10) }\n',
  )
  assert.deepEqual(timerDisableFailures(cwd, [entry(1)]), [
    'intake-server/src/after-brace.ts: only "eslint-disable-next-line clock/no-direct-timers -- real time timer: <reason>" is allowed',
  ])
  rmSync(join(cwd, 'intake-server/src/after-brace.ts'))

  write(
    'intake-server/src/after-paren.ts',
    'export const x = ( /* eslint-disable clock/no-direct-timers */ setTimeout(() => {}, 10) )\n',
  )
  assert.deepEqual(timerDisableFailures(cwd, [entry(1)]), [
    'intake-server/src/after-paren.ts: only "eslint-disable-next-line clock/no-direct-timers -- real time timer: <reason>" is allowed',
  ])
  rmSync(join(cwd, 'intake-server/src/after-paren.ts'))

  write(
    'intake-server/src/inline-off.ts',
    'export const banner = `row ${1} complete`\n/* eslint clock/no-direct-timers: off */\nexport const a = setTimeout(() => {}, 10)\n',
  )
  assert.deepEqual(timerDisableFailures(cwd, [entry(1)]), [
    'intake-server/src/inline-off.ts: inline eslint rule override is forbidden; use eslint-disable-next-line',
  ])
  rmSync(join(cwd, 'intake-server/src/inline-off.ts'))

  // Unicode-escaped inline rule overrides are also refused.
  write(
    'intake-server/src/inline-unicode.ts',
    '/* eslint { "clock/no-direct-\\u0074imers": "off" } */\nexport const a = setTimeout(() => {}, 10)\n',
  )
  assert.deepEqual(timerDisableFailures(cwd, [entry(1)]), [
    'intake-server/src/inline-unicode.ts: inline eslint rule override is forbidden; use eslint-disable-next-line',
  ])
})

test('main enforces realTimeTimers reasons on comment-only edits', (t) => {
  const { cwd, write, commit } = repo(t)
  write(
    'intake-server/src/pool.ts',
    '// eslint-disable-next-line clock/no-direct-timers -- real time timer: pool handle\nexport const t = setTimeout(() => {}, 10)\n',
  )
  write(
    'intake-server/clock-rule.json',
    JSON.stringify({
      legacyTimers: [],
      realTimeTimers: [{ file: 'src/pool.ts', timers: 1, reason: 'pool handle' }],
      socketTimeouts: [],
    }),
  )
  const base = commit('base with valid realTimeTimers')
  assert.equal(main([base], cwd), 0)

  // Removing only the reason comment must fail main() so comment-only CI catches it.
  write(
    'intake-server/src/pool.ts',
    '// eslint-disable-next-line clock/no-direct-timers\nexport const t = setTimeout(() => {}, 10)\n',
  )
  assert.equal(main([base], cwd), 1)
})

test('socketTimeoutFailures verifies member .setTimeout counts and ignores globalThis.setTimeout', (t) => {
  const { cwd, write } = tree(t)
  write(
    'intake-server/src/sock.ts',
    [
      'export function f(s: { setTimeout(ms: number): void }, handlers: Record<number, () => void>) {',
      "  const suffix = ''",
      "  const method = suffix + 'setTimeout' + suffix",
      "  const { length: index } = 'setTimeout'",
      '  handlers[index]()',
      '  s.setTimeout(100)',
      "  s['setTimeout'](0)",
      '  s[method](25)',
      '  globalThis.setTimeout(() => {}, 10)',
      '  globalThis.globalThis.setTimeout(() => {}, 10)',
      "  globalThis['setTimeout'](() => {}, 10)",
      '  globalThis[method](() => {}, 10)',
      '}',
      'export function shadowed(globalThis: { setTimeout(ms: number): void }) {',
      "  globalThis['setTimeout'](50)",
      '}',
      'export const namedFn = function named(globalThis: { setTimeout(ms: number): void }) {',
      '  globalThis.setTimeout(60)',
      '}',
      'export function defaultInit(x = globalThis.setTimeout(() => {}, 10)) {',
      '  const globalThis = { setTimeout(_ms: number) {} }',
      '  globalThis.setTimeout(70)',
      '  return x',
      '}',
      '',
    ].join('\n'),
  )
  write(
    'intake-server/src/mod-shadow.ts',
    'const globalThis = { setTimeout(_ms: number) {} }\nglobalThis.setTimeout(10)\n',
  )
  write('intake-server/src/sock.test.ts', 'export const x = (s: any) => s.setTimeout(10)\n')
  write('intake-server/src/time/clock.ts', 'export const x = (s: any) => s.setTimeout(10)\n')

  const entry = (calls, reason = 'socket idle reset') => ({ file: 'src/sock.ts', calls, reason })
  const modEntry = { file: 'src/mod-shadow.ts', calls: 1, reason: 'module-level local socket' }
  assert.deepEqual(socketTimeoutFailures(cwd, [entry(6), modEntry]), [])
  assert.deepEqual(socketTimeoutFailures(cwd, [modEntry]), [
    'intake-server/src/sock.ts: 6 member .setTimeout() call(s) with no socketTimeouts entry',
  ])
  assert.deepEqual(socketTimeoutFailures(cwd, [entry(1), modEntry]), [
    'intake-server/src/sock.ts: 6 member .setTimeout() call(s), socketTimeouts says 1',
  ])
  assert.deepEqual(socketTimeoutFailures(cwd, [entry(6, ''), modEntry]), [
    'intake-server/src/sock.ts: socketTimeouts entry has no reason',
  ])
  assert.deepEqual(
    socketTimeoutFailures(cwd, [
      entry(6),
      modEntry,
      { file: 'src/none.ts', calls: 1, reason: 'r' },
    ]),
    ['intake-server/src/none.ts: socketTimeouts says 1, found none'],
  )
})

test('in the checked-in tree legacyTimers has no stale entries and realTimeTimers/socketTimeouts match', async () => {
  const { noDirectTimersRule, readRuleFile } = await import('../eslint/clock.mjs')
  const rule = readRuleFile(ROOT)

  const eslint = new ESLint({
    cwd: ROOT,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ['intake-server/src/**/*.ts'],
        languageOptions: { parser: tseslint.parser },
        plugins: { clock: { rules: { 'no-direct-timers': noDirectTimersRule } } },
        rules: { 'clock/no-direct-timers': 'error' },
      },
    ],
  })
  const lintCounts = async (files) => {
    const counts = new Map()
    if (files.length === 0) return counts
    for (const result of await eslint.lintFiles(files)) {
      const rel = result.filePath.slice(ROOT.length + 1).replaceAll('\\', '/')
      counts.set(rel, result.messages.filter((m) => m.ruleId === 'clock/no-direct-timers').length)
    }
    return counts
  }

  assert.deepEqual(await staleFailures(ROOT, rule.legacyTimers, lintCounts), [])
  assert.deepEqual(timerDisableFailures(ROOT, rule.realTimeTimers), [])
  assert.deepEqual(socketTimeoutFailures(ROOT, rule.socketTimeouts), [])
})
