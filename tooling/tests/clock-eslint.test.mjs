import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { ESLint } from 'eslint'
import tseslint from 'typescript-eslint'
import { testSupportAllowed, testSupportImports, testSupportSyntax } from '../../eslint.config.mjs'
import clockConfig from '../eslint/clock.mjs'

const REPOSITORY = resolve(import.meta.dirname, '../..')

const RULE = {
  entryPoints: ['src/main.ts', 'src/dev/fake-main.ts'],
  // The rule file has no list of exempt read or timer files, so these keys exempt nothing.
  legacy: ['src/agents/exempt.ts'],
  legacyTimers: ['src/agents/legacy-timer.ts'],
  realTime: [{ file: 'src/agents/slicer.ts', reads: 1, reason: 'measures real work' }],
  realTimeTimers: [{ file: 'src/agents/real-timer.ts', timers: 1, reason: 'native pool handle' }],
}

const READS = [
  'export const a = Date.now()',
  'export const b = [1].map(Date.now)',
  'export const c = new Date()',
  'export const d = Date()',
  'export const e = performance.now()',
  'export const f = performance.timeOrigin',
  'export const g = new Date(0)',
  "export const h = Date.parse('2026-01-01')",
  'export const i = (clock: { epochMs(): number }) => clock.epochMs()',
]
const READ_LINES = [1, 2, 3, 4, 5, 6]
const TIMERS = [
  'export const t1 = setTimeout(() => {}, 10)',
  'export const t2 = setInterval(() => {}, 10)',
  'export const t3 = setTimeout',
  'export const t4 = globalThis.setTimeout(() => {}, 10)',
  'export const t5 = globalThis.setInterval(() => {}, 10)',
  'export const t6 = AbortSignal.timeout(10)',
  "import { setTimeout as delay } from 'node:timers/promises'",
  "import { setInterval as repeat } from 'timers'",
  "import * as timersNs from 'node:timers'",
  "export const t7 = () => import('node:timers/promises')",
  'export const { setTimeout: destructuredTimeout } = globalThis',
  'export const { "setTimeout": quotedDestructuredTimeout } = globalThis',
  'export const { timeout: destructuredAbort } = AbortSignal',
  'export const { "timeout": quotedDestructuredAbort } = AbortSignal',
  'export const globalAbortTimeout = globalThis.AbortSignal.timeout(10)',
  'export const { timeout: destructuredGlobalAbort } = globalThis.AbortSignal',
  'export const nonNullAbort = (AbortSignal!).timeout(10)',
  'export const { AbortSignal: { timeout: nestedAbortTimeout } } = globalThis',
  'export const doubleGlobal = globalThis.globalThis.setTimeout(() => {}, 10)',
  'export function defaultParamDestructure({ setTimeout: later } = globalThis) { return later }',
  'export function defaultParamInit(x = globalThis.setTimeout(() => {}, 10)) { const globalThis = { setTimeout() {} }; return [x, globalThis] }',
  "import { default as timersDefault } from 'node:timers'",
  "export { default as timersReexport } from 'node:timers'",
  "import { scheduler } from 'node:timers/promises'",
  "export { scheduler as schedulerReexport } from 'node:timers/promises'",
  "export const dynTimer = async () => { const { setTimeout: s } = await import('node:timers/promises'); return s }",
  "export const dynAsConst = async () => (await import('node:timers/promises' as const)).setTimeout(1)",
  "export const dynConstMod = async () => { const mod = 'node:timers/promises'; const { setTimeout: delay } = await import(mod); return delay }",
  "export const constComputedKey = () => { const key = 'setInterval'; return globalThis[key](() => {}, 10) }",
  "export const constReusedPart = () => { const suffix = ''; const key = suffix + 'setTimeout' + suffix; return globalThis[key](() => {}, 10) }",
  "export const constDestructureKey = () => { const key = 'timeout'; const { [key]: t } = AbortSignal; return t }",
  "import { createRequire } from 'node:module'",
  "import Module from 'node:module'",
  "import { getBuiltinModule } from 'node:process'",
  "export const cjsTimer = () => { const load = createRequire(import.meta.url); const { setInterval: r } = load('node:timers'); return r }",
  "export const cjsDestructured = () => { const { createRequire: cr } = Module; const { setTimeout: s } = cr(import.meta.url)('node:timers/promises'); return s }",
  "export const builtinTimer = () => getBuiltinModule('node:timers/promises')",
  "export const dynThenFn = () => import('node:timers/promises').then(function ({ setImmediate }) { return arguments[0].scheduler.wait(1) })",
  "export { setTimeout as reexportedTimeout } from 'node:timers'",
  "export * from 'node:timers/promises'",
  "import { setImmediate as immediate } from 'node:timers/promises'",
  "import * as timersImmOnly from 'node:timers'",
  "export { setImmediate as reexportedImmediate } from 'node:timers/promises'",
  'export const nsImmOnly = () => timersImmOnly.setImmediate(() => {})',
  "export const cjsImmediate = () => { const load = createRequire(import.meta.url); const { setImmediate: imm } = load('node:timers/promises'); return imm }",
  "export const builtinImmediate = () => { const { setImmediate: imm } = getBuiltinModule('node:timers/promises') as typeof import('node:timers/promises'); return imm }",
  "export const cyclicLoader = () => { const load: (id: string) => unknown = load; const a: (id: string) => unknown = b; const b: (id: string) => unknown = a; return [load('node:timers'), a('node:timers')] }",
  "export const localLoader = (load: (name: string) => { setTimeout(): void }) => load('node:timers')",
  "export const destructuredLengthOk = (handlers: Record<number, () => void>) => { const { length: index } = 'setTimeout'; return handlers[index]() }",
  "export const dynImmediate = async () => { const { setImmediate: imm } = await import('node:timers/promises'); return imm }",
  "export const dynImmediateConstMod = async () => { const mod = 'node:timers/promises'; const { setImmediate: imm } = await import(mod); return imm }",
  "export const dynImmediateWrapped = async () => { const { setImmediate: imm } = (await import('node:timers/promises'))!; return imm }",
  "export const dynImmediateThen = () => import('node:timers/promises').then(({ setImmediate }) => setImmediate())",
  "export const dynImmediateThenWrapped = () => import('node:timers/promises').then((({ setImmediate }) => setImmediate())!)",
  "export const dynImmediateThenInst = () => import('node:timers/promises').then(((<T>({ setImmediate }: { setImmediate: () => T }) => setImmediate()))<Promise<void>>)",
  "export const dynImmediateMember = async () => (await import('node:timers/promises')).setImmediate",
  "export type { setTimeout as TimeoutType } from 'node:timers'",
  'export const ok1 = setImmediate(() => {})',
  'export const ok2 = (sock: { setTimeout(ms: number): void }) => sock.setTimeout(10)',
  'export type Handle = ReturnType<typeof setTimeout>',
  'export const ok3 = (setTimeout: () => void) => setTimeout()',
  'export const ok4 = (globalThis: { setTimeout(): void; AbortSignal: { timeout(): void } }, AbortSignal: { timeout(): void }) => { const key = "setTimeout"; const { "setTimeout": s } = globalThis; const { "timeout": t } = AbortSignal; const { AbortSignal: { timeout: gt } } = globalThis; const fn = ({ setTimeout: d } = globalThis) => d; return [s, t, gt, fn, globalThis[key](), (AbortSignal!).timeout()] }',
  'export const ok5 = [delay, repeat, timersNs, timersDefault, scheduler, immediate]',
]
const TIMER_LINES = [
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27,
  28, 29, 30, 31, 35, 36, 37, 38, 39, 40,
]
const TEST_SUPPORT = "export const support = () => import('#test/support/clocks.ts')"

// File: its lines, and the line numbers ESLint must refuse.
const FILES = {
  'time/clock.ts': [...READS, ...TIMERS],
  'time/deadline.ts': [
    "import { systemClock } from './clock.ts'",
    "import type { Clock } from './clock.ts'",
    "export const later = () => import('./clock.ts')",
    "import './install.ts'",
    "export const install = () => import('./install.ts')",
  ],
  'setup/steps.ts': ["import './install.ts'"],
  'agents/library.ts': [
    ...READS,
    "import { systemClock } from '#/time/clock.ts'",
    "import { processStartedAt } from '../time/clock.ts'",
    "import type { Clock } from '#/time/clock.ts'",
    "import { type Clock as C, systemClock as real } from '#/time/clock.ts'",
    "export const later = () => import('#/time/clock.ts')",
    "export const relative = () => import('../time/clock.ts')",
    "import { helper } from '#test/support/clocks.ts'",
    TEST_SUPPORT,
    "import { clock } from './time/clock-face.ts'",
    "import { clock as processClock } from '#/time/clock.ts'",
    "import { installClock } from '#/time/clock.ts'",
    "import '#/time/install.ts'",
    "import '../time/install.ts'",
    "export const install = () => import('#/time/install.ts')",
  ],
  'agents/timers.ts': TIMERS,
  'agents/ambient-timer.ts': [
    'declare const setInterval: (cb: () => void, ms: number) => unknown',
    'declare const globalThis: { setInterval(cb: () => void, ms: number): unknown }',
    'export const a = setInterval(() => {}, 10)',
    'export const b = globalThis.setInterval(() => {}, 10)',
  ],
  'agents/legacy-timer.ts': [...TIMERS, 'export const readStillFails = Date.now()'],
  'agents/real-timer.ts': [
    '// eslint-disable-next-line clock/no-direct-timers -- real time timer: native pool handle',
    'export const allowed = setTimeout(() => {}, 10)',
    'export const denied = setTimeout(() => {}, 10)',
  ],
  'agents/cross-category.ts': [
    '// eslint-disable-next-line no-restricted-properties -- real time: measures real work',
    'export const a = [Date.now(), setTimeout(() => {}, 10)]',
    '// eslint-disable-next-line clock/no-direct-timers -- real time timer: native pool handle',
    'export const b = [Date.now(), setTimeout(() => {}, 10)]',
  ],
  'time/install.ts': ["import { installClock, systemClock } from './clock.ts'"],
  'time/clock.test.ts': ["import { installClock, systemClock } from './clock.ts'"],
  'time/other.test.ts': [
    "import './install.ts'",
    "export const install = () => import('./install.ts')",
    "export const module = () => import('./clock.ts')",
    "import { installClock } from './clock.ts'",
    "import { clock } from './clock.ts'",
  ],
  'agents/exempt.ts': [...READS, "import { systemClock } from '#/time/clock.ts'"],
  'agents/slicer.ts': [
    '// eslint-disable-next-line no-restricted-properties -- real time: measures real work',
    'export const started = performance.now()',
    'export const again = performance.now()',
  ],
  'agents/library.test.ts': [
    ...READS,
    "import { systemClock } from '#/time/clock.ts'",
    "import { installClock } from '#/time/clock.ts'",
    "import '#/time/install.ts'",
    "export const module = () => import('#/time/clock.ts')",
    ...TIMERS,
  ],
  'main.ts': [
    ...READS,
    "import { systemClock } from '#/time/clock.ts'",
    "export const later = () => import('./time/clock.ts')",
    TEST_SUPPORT,
    "import '#/time/install.ts'",
    "import './time/install.ts'",
    'export const mainTimer = setTimeout(() => {}, 10)',
  ],
  'dev/fake-main.ts': [
    ...READS,
    "import { systemClock } from '#/time/clock.ts'",
    "import { helper } from '#test/support/clocks.ts'",
    TEST_SUPPORT,
    'export const fakeTimer = setTimeout(() => {}, 10)',
  ],
  'dev/fake-inventory.ts': [
    "import { systemClock } from '#/time/clock.ts'",
    "import { helper } from '#test/support/clocks.ts'",
    "import { inventory } from '../../tests/fixtures/inventory-fake.ts'",
    TEST_SUPPORT,
  ],
  'dev/helper.ts': ["import { systemClock } from '../time/clock.ts'"],
}

const REFUSED = {
  'time/deadline.ts': [1, 3, 4, 5],
  'agents/library.ts': [...READ_LINES, 10, 11, 13, 14, 15, 16, 17, 20, 21, 22, 23],
  'agents/timers.ts': TIMER_LINES,
  'agents/ambient-timer.ts': [3, 4],
  'agents/legacy-timer.ts': [...TIMER_LINES, 64],
  'agents/real-timer.ts': [3],
  'agents/cross-category.ts': [2, 4],
  'agents/library.test.ts': [11, 12, 13],
  'time/other.test.ts': [1, 2, 3, 4],
  'agents/exempt.ts': [...READ_LINES, 10],
  'agents/slicer.ts': [3],
  'main.ts': [...READ_LINES, 12, 15],
  'dev/fake-main.ts': [...READ_LINES, 11, 12, 13],
  'dev/fake-inventory.ts': [1],
  'dev/helper.ts': [1],
}

function fixture(t, rule) {
  const root = mkdtempSync(join(tmpdir(), 'invimport-clock-rule-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const write = (file, text) => {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  write('intake-server/clock-rule.json', JSON.stringify(rule))
  for (const [file, lines] of Object.entries(FILES)) {
    write(`intake-server/src/${file}`, `${lines.join('\n')}\n`)
  }
  return root
}

async function refusedLines(root) {
  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: [
      { files: ['**/*.ts'], languageOptions: { parser: tseslint.parser } },
      // The block the root config gives every intake-server source, which the clock's blocks extend.
      {
        files: ['intake-server/src/**/*.ts'],
        ignores: ['intake-server/src/**/*.test.ts', ...testSupportAllowed],
        rules: {
          'no-restricted-imports': ['error', testSupportImports],
          'no-restricted-syntax': ['error', ...testSupportSyntax],
        },
      },
      ...clockConfig(root, {
        imports: testSupportImports,
        syntax: testSupportSyntax,
        withoutThem: testSupportAllowed,
      }),
    ],
  })
  const refused = {}
  for (const result of await eslint.lintFiles(['intake-server/src'])) {
    const file = result.filePath.slice(join(root, 'intake-server/src/').length)
    assert.equal(result.fatalErrorCount, 0, `${file} did not parse`)
    for (const message of result.messages) {
      ;(refused[file] ??= []).push(message.line)
    }
  }
  for (const lines of Object.values(refused)) {
    lines.sort((left, right) => left - right)
  }
  return refused
}

test('the clock rules refuse direct reads and the real clock outside the listed files', async (t) => {
  const root = fixture(t, RULE)

  assert.deepEqual(await refusedLines(root), REFUSED)
})

test('the root config applies the clock rules to an intake source that is not listed', async () => {
  // The text is linted at the path of a real file: the typed parser needs one it knows.
  const eslint = new ESLint({ cwd: REPOSITORY })
  const lint = async (file) => {
    const [result] = await eslint.lintText(
      [
        "import { systemClock } from '#/time/clock.ts'",
        'export const at = Date.now() + systemClock.now()',
        'export const wait = setTimeout(() => {}, 10)',
        '',
      ].join('\n'),
      { filePath: join(REPOSITORY, file) },
    )
    return result.messages.map((message) => `${message.line}: ${message.ruleId}`)
  }

  assert.deepEqual(await lint('intake-server/src/processing/match/sweep.service.ts'), [
    '1: no-restricted-imports',
    '2: no-restricted-properties',
    '3: clock/no-direct-timers',
  ])
  assert.deepEqual(await lint('intake-server/src/main.ts'), [
    '2: no-restricted-properties',
    '3: clock/no-direct-timers',
  ])
})

test('the clock rules need the rule file', () => {
  const root = mkdtempSync(join(tmpdir(), 'invimport-clock-rule-'))
  try {
    assert.throws(
      () => clockConfig(root, { imports: testSupportImports, syntax: [], withoutThem: [] }),
      /ENOENT/,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
