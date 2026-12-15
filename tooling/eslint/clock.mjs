// ESLint rules that keep intake-server time reads behind the injected clock. Entry points and the
// files still to convert are listed in intake-server/clock-rule.json. See
// intake-server/CODE_GUIDELINES.md.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const RULE_FILE = 'intake-server/clock-rule.json'
const PACKAGE = 'intake-server'
const CLOCK_MODULE = 'src/time/clock.ts'
const SOURCES = `${PACKAGE}/src/**/*.ts`
const TESTS = `${PACKAGE}/src/**/*.test.ts`

const READ_MESSAGE =
  'Read time from the injected Clock (src/time/clock.ts), not from the global. See intake-server/CODE_GUIDELINES.md.'
const IMPORT_MESSAGE =
  'Only entry points import the real clock; take a Clock from the caller. See intake-server/CODE_GUIDELINES.md.'

/** `Date.now`, `performance.now` and `performance.timeOrigin`, called or passed by reference. */
const readProperties = [
  { object: 'Date', property: 'now', message: READ_MESSAGE },
  { object: 'performance', property: 'now', message: READ_MESSAGE },
  { object: 'performance', property: 'timeOrigin', message: READ_MESSAGE },
]

/** `new Date()` with no argument, and `Date()` called as a function. */
const readSelectors = [
  { selector: "NewExpression[callee.name='Date'][arguments.length=0]", message: READ_MESSAGE },
  { selector: "CallExpression[callee.name='Date']", message: READ_MESSAGE },
]

// `#/time/clock.ts`, or a relative path that ends in `time/clock.ts`.
const CLOCK_SPECIFIER = '(?:^#/|^(?:\\.\\.?/)+(?:[^/]+/)*)time/clock\\.ts$'
// The same in a selector, where `/` ends the pattern and is written as an escape.
const CLOCK_SPECIFIER_IN_SELECTOR = CLOCK_SPECIFIER.replaceAll('/', '\\u002f')

const realClockImport = (specifier) => ({
  regex: specifier,
  importNames: ['systemClock', 'processStartedAt'],
  message: IMPORT_MESSAGE,
})

const realClockDynamicImport = (specifier) => ({
  selector: `ImportExpression[source.value=/${specifier}/], ImportExpression[source.quasis.0.value.cooked=/${specifier}/]`,
  message: IMPORT_MESSAGE,
})

export function readRuleFile(root) {
  const rule = JSON.parse(readFileSync(join(root, RULE_FILE), 'utf8'))
  return {
    entryPoints: rule.entryPoints ?? [],
    legacy: rule.legacy ?? [],
    realTime: rule.realTime ?? [],
  }
}

/** The rules for reading time directly, alone, for checks that lint one file with nothing else. */
export const readRules = {
  'no-restricted-properties': ['error', ...readProperties],
  'no-restricted-syntax': ['error', ...readSelectors],
}

/**
 * The config blocks for intake-server sources. `imports` and `syntax` are the options the config
 * already gives `no-restricted-imports` and `no-restricted-syntax` there, and `withoutThem` the
 * files exempt from those; flat config replaces a rule's options, so each block repeats them.
 */
export default function clockConfig(root, { imports, syntax, withoutThem }) {
  const rule = readRuleFile(root)
  const inPackage = (file) => `${PACKAGE}/${file}`
  const legacy = rule.legacy.map(inPackage)
  const entryPoints = rule.entryPoints.map(inPackage)
  const unchecked = [TESTS, ...legacy, inPackage(CLOCK_MODULE)]
  const exempt = new Set(withoutThem)

  const block = ({ files, ignores, existing, realClock, sibling = false }) => {
    const specifier = sibling ? `${CLOCK_SPECIFIER}|^\\./clock\\.ts$` : CLOCK_SPECIFIER
    const inSelector = sibling
      ? `${CLOCK_SPECIFIER_IN_SELECTOR}|^\\.\\u002fclock\\.ts$`
      : CLOCK_SPECIFIER_IN_SELECTOR
    const patterns = [
      ...(existing ? imports.patterns : []),
      ...(realClock ? [] : [realClockImport(specifier)]),
    ]
    return {
      files,
      ...(ignores ? { ignores } : {}),
      rules: {
        'no-restricted-properties': ['error', ...readProperties],
        'no-restricted-syntax': [
          'error',
          ...(existing ? syntax : []),
          ...readSelectors,
          ...(realClock ? [] : [realClockDynamicImport(inSelector)]),
        ],
        ...(patterns.length ? { 'no-restricted-imports': ['error', { patterns }] } : {}),
      },
    }
  }

  const timeDirectory = `${PACKAGE}/src/time/*.ts`
  const blocks = [
    block({
      files: [SOURCES],
      ignores: [...unchecked, ...entryPoints, ...withoutThem, timeDirectory],
      existing: true,
      realClock: false,
    }),
    // A file beside the clock module can also name it `./clock.ts`.
    block({
      files: [timeDirectory],
      ignores: [...unchecked, ...entryPoints, ...withoutThem],
      existing: true,
      realClock: false,
      sibling: true,
    }),
  ]
  const checkedEntryPoints = entryPoints.filter((file) => !legacy.includes(file))
  const plainEntryPoints = checkedEntryPoints.filter((file) => !exempt.has(file))
  if (plainEntryPoints.length) {
    blocks.push(block({ files: plainEntryPoints, existing: true, realClock: true }))
  }
  for (const file of withoutThem) {
    if (legacy.includes(file)) {
      continue
    }
    blocks.push(block({ files: [file], existing: false, realClock: entryPoints.includes(file) }))
  }
  return blocks
}
