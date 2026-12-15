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
  entryPoints: ['src/main.ts', 'src/dev/fake-main.ts', 'src/legacy-main.ts'],
  legacy: ['src/agents/legacy.ts', 'src/legacy-main.ts'],
  realTime: [{ file: 'src/agents/slicer.ts', reads: 1, reason: 'measures real work' }],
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
const TEST_SUPPORT = "export const support = () => import('#test/support/clocks.ts')"

// File: its lines, and the line numbers ESLint must refuse.
const FILES = {
  'time/clock.ts': READS,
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
  'time/install.ts': ["import { installClock, systemClock } from './clock.ts'"],
  'time/clock.test.ts': ["import { installClock, systemClock } from './clock.ts'"],
  'time/other.test.ts': [
    "import './install.ts'",
    "export const install = () => import('./install.ts')",
    "export const module = () => import('./clock.ts')",
    "import { installClock } from './clock.ts'",
    "import { clock } from './clock.ts'",
  ],
  'agents/legacy.ts': [
    ...READS,
    "import { systemClock } from '#/time/clock.ts'",
    "export const later = () => import('#/time/clock.ts')",
    "import { helper } from '#test/support/clocks.ts'",
    TEST_SUPPORT,
    "import { installClock } from '#/time/clock.ts'",
    "import '#/time/install.ts'",
    "export const install = () => import('../time/install.ts')",
  ],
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
  ],
  'main.ts': [
    ...READS,
    "import { systemClock } from '#/time/clock.ts'",
    "export const later = () => import('./time/clock.ts')",
    TEST_SUPPORT,
    "import '#/time/install.ts'",
    "import './time/install.ts'",
  ],
  'legacy-main.ts': [...READS, "import { systemClock } from './time/clock.ts'", TEST_SUPPORT],
  'dev/fake-main.ts': [
    ...READS,
    "import { systemClock } from '#/time/clock.ts'",
    "import { helper } from '#test/support/clocks.ts'",
    TEST_SUPPORT,
  ],
  'dev/helper.ts': ["import { systemClock } from '../time/clock.ts'"],
}

const REFUSED = {
  'time/deadline.ts': [1, 3, 4, 5],
  'agents/library.ts': [...READ_LINES, 10, 11, 13, 14, 15, 16, 17, 20, 21, 22, 23],
  'agents/library.test.ts': [11, 12, 13],
  'time/other.test.ts': [1, 2, 3, 4],
  'agents/legacy.ts': [11, 12, 13, 14, 15, 16],
  'agents/slicer.ts': [3],
  'main.ts': [...READ_LINES, 12],
  'legacy-main.ts': [11],
  'dev/fake-main.ts': READ_LINES,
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
      "import { systemClock } from '#/time/clock.ts'\nexport const at = Date.now() + systemClock.now()\n",
      { filePath: join(REPOSITORY, file) },
    )
    return result.messages.map((message) => `${message.line}: ${message.ruleId}`)
  }

  assert.deepEqual(await lint('intake-server/src/processing/match/sweep.service.ts'), [
    '1: no-restricted-imports',
    '2: no-restricted-properties',
  ])
  assert.deepEqual(await lint('intake-server/src/main.ts'), ['2: no-restricted-properties'])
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
