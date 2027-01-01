'use strict'

const assert = require('node:assert/strict')
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { dirname, join, resolve } = require('node:path')
const { test } = require('node:test')
const { main, socketTimeoutFailures, timerDisableFailures } = require('../clock/timer-audits.cjs')

const ROOT = resolve(__dirname, '../..')

function tree(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'invimport-clock-timer-audits-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const write = (file, text) => {
    mkdirSync(dirname(join(cwd, file)), { recursive: true })
    writeFileSync(join(cwd, file), text)
  }
  return { cwd, write }
}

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
  const { cwd, write } = tree(t)
  write(
    'intake-server/src/pool.ts',
    '// eslint-disable-next-line clock/no-direct-timers -- real time timer: pool handle\nexport const t = setTimeout(() => {}, 10)\n',
  )
  write(
    'intake-server/clock-rule.json',
    JSON.stringify({
      realTimeTimers: [{ file: 'src/pool.ts', timers: 1, reason: 'pool handle' }],
      socketTimeouts: [],
    }),
  )
  assert.equal(main(cwd), 0)

  // Removing only the reason comment must fail main() so comment-only CI catches it.
  write(
    'intake-server/src/pool.ts',
    '// eslint-disable-next-line clock/no-direct-timers\nexport const t = setTimeout(() => {}, 10)\n',
  )
  assert.equal(main(cwd), 1)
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

test('in the checked-in tree realTimeTimers and socketTimeouts match', () => {
  const rule = JSON.parse(readFileSync(join(ROOT, 'intake-server/clock-rule.json'), 'utf8'))
  assert.equal('legacyTimers' in rule, false)
  assert.deepEqual(timerDisableFailures(ROOT, rule.realTimeTimers), [])
  assert.deepEqual(socketTimeoutFailures(ROOT, rule.socketTimeouts), [])
})
