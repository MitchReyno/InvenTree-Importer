// ESLint rules that keep intake-server time reads behind the process-wide clock, and its install in
// the entry points, which intake-server/clock-rule.json lists. See
// intake-server/CODE_GUIDELINES.md.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const RULE_FILE = 'intake-server/clock-rule.json'
const PACKAGE = 'intake-server'
const CLOCK_MODULE = 'src/time/clock.ts'
const INSTALL_MODULE = 'src/time/install.ts'
const CLOCK_TEST = 'src/time/clock.test.ts'
const SOURCES = `${PACKAGE}/src/**/*.ts`
const TESTS = `${PACKAGE}/src/**/*.test.ts`
const ALL_TESTS = `${PACKAGE}/{src,tests}/**/*.test.ts`

const READ_MESSAGE =
  'Read time from `clock` (src/time/clock.ts), not from the global. See intake-server/CODE_GUIDELINES.md.'
const TIMER_MESSAGE =
  'Schedule timers through `clock` (src/time/clock.ts), not directly. See intake-server/CODE_GUIDELINES.md.'
const IMPORT_MESSAGE =
  'Only entry points install or import the real clock; read `clock`. See intake-server/CODE_GUIDELINES.md.'
const TEST_INSTALL_MESSAGE =
  'A test installs a clock with useSystemClock() or useClock() from tests/support/clocks.ts.'

const TIMER_GLOBALS = new Set(['setTimeout', 'setInterval'])
const TIMER_MODULES = /^(?:node:)?timers(?:\/promises)?$/

function staticPropertyName(node) {
  if (!node.computed && node.property.type === 'Identifier') return node.property.name
  if (node.property.type === 'Literal' && typeof node.property.value === 'string')
    return node.property.value
  if (node.property.type === 'TemplateLiteral' && node.property.expressions.length === 0)
    return node.property.quasis[0]?.value?.cooked ?? null
  return null
}

function staticPatternKey(prop) {
  if (!prop.computed && prop.key.type === 'Identifier') return prop.key.name
  if (prop.key.type === 'Literal' && typeof prop.key.value === 'string') return prop.key.value
  if (prop.key.type === 'TemplateLiteral' && prop.key.expressions.length === 0)
    return prop.key.quasis[0]?.value?.cooked ?? null
  return null
}

function isUnshadowedGlobal(scope, node, name) {
  if (!node || node.type !== 'Identifier' || node.name !== name) return false
  for (let current = scope; current; current = current.upper) {
    const variable = current.set.get(name)
    if (variable) return variable.defs.length === 0
  }
  return true
}

function isGlobalObject(scope, node) {
  if (isUnshadowedGlobal(scope, node, 'globalThis') || isUnshadowedGlobal(scope, node, 'global')) {
    return true
  }
  if (node?.type === 'MemberExpression') {
    const prop = staticPropertyName(node)
    return (prop === 'globalThis' || prop === 'global') && isGlobalObject(scope, node.object)
  }
  return false
}

function isGlobalAbortSignal(scope, node) {
  if (isUnshadowedGlobal(scope, node, 'AbortSignal')) return true
  return (
    node?.type === 'MemberExpression' &&
    staticPropertyName(node) === 'AbortSignal' &&
    isGlobalObject(scope, node.object)
  )
}

/**
 * Local ESLint rule (`clock/no-direct-timers`) refusing direct `setTimeout`, `setInterval`,
 * `globalThis.setTimeout`/`setInterval`, `AbortSignal.timeout`, destructuring from those globals,
 * and runtime timer imports/re-exports from `node:timers`/`timers` (including `/promises`), while
 * allowing `setImmediate`, type-only imports/exports, shadowed local bindings, and member
 * `.setTimeout()` calls (tracked separately in `socketTimeouts`).
 */
export const noDirectTimersRule = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const reported = new Set()
    const reportGlobalRef = (ref) => {
      if (ref.isValueReference === false) return
      const id = ref.identifier
      if (id.parent?.type === 'TSTypeQuery' || reported.has(id)) return
      reported.add(id)
      context.report({ node: id, message: TIMER_MESSAGE })
    }
    const checkDestructuring = (pattern, source) => {
      if (!pattern || pattern.type !== 'ObjectPattern' || !source) return
      const scope = context.sourceCode.getScope(pattern)
      const isGlobalObj = isGlobalObject(scope, source)
      const isAbortSignal = isGlobalAbortSignal(scope, source)
      if (!isGlobalObj && !isAbortSignal) return
      for (const prop of pattern.properties) {
        if (prop.type !== 'Property') continue
        const key = staticPatternKey(prop)
        if ((isGlobalObj && TIMER_GLOBALS.has(key)) || (isAbortSignal && key === 'timeout')) {
          context.report({ node: prop, message: TIMER_MESSAGE })
        }
      }
    }
    return {
      'Program:exit'(program) {
        const scope = context.sourceCode.getScope(program)
        for (const ref of scope.through) {
          if (TIMER_GLOBALS.has(ref.identifier.name)) reportGlobalRef(ref)
        }
        for (const variable of scope.variables) {
          if (variable.defs.length === 0 && TIMER_GLOBALS.has(variable.name)) {
            for (const ref of variable.references) reportGlobalRef(ref)
          }
        }
      },
      MemberExpression(node) {
        const prop = staticPropertyName(node)
        const scope = context.sourceCode.getScope(node)
        if (
          (isGlobalObject(scope, node.object) && TIMER_GLOBALS.has(prop)) ||
          (isGlobalAbortSignal(scope, node.object) && prop === 'timeout')
        ) {
          context.report({ node, message: TIMER_MESSAGE })
        }
      },
      VariableDeclarator(node) {
        checkDestructuring(node.id, node.init)
      },
      AssignmentExpression(node) {
        checkDestructuring(node.left, node.right)
      },
      ImportDeclaration(node) {
        if (
          node.importKind === 'type' ||
          typeof node.source.value !== 'string' ||
          !TIMER_MODULES.test(node.source.value)
        ) {
          return
        }
        for (const spec of node.specifiers) {
          if (spec.type === 'ImportSpecifier') {
            if (spec.importKind === 'type') continue
            const imported =
              spec.imported.type === 'Identifier' ? spec.imported.name : spec.imported.value
            if (TIMER_GLOBALS.has(imported)) context.report({ node: spec, message: TIMER_MESSAGE })
          } else {
            context.report({ node: spec, message: TIMER_MESSAGE })
          }
        }
      },
      ExportNamedDeclaration(node) {
        if (
          node.exportKind === 'type' ||
          !node.source ||
          typeof node.source.value !== 'string' ||
          !TIMER_MODULES.test(node.source.value)
        ) {
          return
        }
        for (const spec of node.specifiers) {
          if (spec.exportKind === 'type') continue
          const local = spec.local.type === 'Identifier' ? spec.local.name : spec.local.value
          if (TIMER_GLOBALS.has(local)) context.report({ node: spec, message: TIMER_MESSAGE })
        }
      },
      ExportAllDeclaration(node) {
        if (
          node.exportKind === 'type' ||
          !node.source ||
          typeof node.source.value !== 'string' ||
          !TIMER_MODULES.test(node.source.value)
        ) {
          return
        }
        context.report({ node, message: TIMER_MESSAGE })
      },
      ImportExpression(node) {
        const specifier =
          node.source.type === 'Literal' && typeof node.source.value === 'string'
            ? node.source.value
            : node.source.type === 'TemplateLiteral' && node.source.expressions.length === 0
              ? (node.source.quasis[0]?.value?.cooked ?? '')
              : null
        if (specifier !== null && TIMER_MODULES.test(specifier)) {
          context.report({ node, message: TIMER_MESSAGE })
        }
      },
    }
  },
}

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

// `#/time/install.ts`, or a relative path that ends in `time/install.ts`.
const INSTALL_SPECIFIER = '(?:^#/|^(?:\\.\\.?/)+(?:[^/]+/)*)time/install\\.ts$'

const realClockImport = (specifier) => ({
  regex: specifier,
  importNames: ['systemClock', 'processStartedAt', 'installClock'],
  message: IMPORT_MESSAGE,
})

const installImport = (specifier) => ({ regex: specifier, message: IMPORT_MESSAGE })

const dynamicImport = (specifier, message = IMPORT_MESSAGE) => ({
  selector: `ImportExpression[source.value=/${specifier}/], ImportExpression[source.quasis.0.value.cooked=/${specifier}/]`,
  message,
})

export function readRuleFile(root) {
  const rule = JSON.parse(readFileSync(join(root, RULE_FILE), 'utf8'))
  return {
    entryPoints: rule.entryPoints ?? [],
    testEntryPoints: rule.testEntryPoints ?? [],
    realTime: rule.realTime ?? [],
    legacyTimers: rule.legacyTimers ?? [],
    realTimeTimers: rule.realTimeTimers ?? [],
    socketTimeouts: rule.socketTimeouts ?? [],
  }
}

/**
 * The config blocks for intake-server sources. `imports` and `syntax` are the options the config
 * already gives `no-restricted-imports` and `no-restricted-syntax` there, and `withoutThem` the
 * files exempt from those; flat config replaces a rule's options, so each block repeats them.
 */
export default function clockConfig(root, { imports, syntax, withoutThem }) {
  const rule = readRuleFile(root)
  const inPackage = (file) => `${PACKAGE}/${file}`
  const entryPoints = [...rule.entryPoints, INSTALL_MODULE].map(inPackage)
  const unchecked = [TESTS, inPackage(CLOCK_MODULE)]
  const exempt = new Set(withoutThem)

  const block = ({ files, ignores, existing, realClock, sibling = false }) => {
    const specifier = sibling ? `${CLOCK_SPECIFIER}|^\\./clock\\.ts$` : CLOCK_SPECIFIER
    const inSelector = sibling
      ? `${CLOCK_SPECIFIER_IN_SELECTOR}|^\\.\\u002fclock\\.ts$`
      : CLOCK_SPECIFIER_IN_SELECTOR
    const install = sibling ? `${INSTALL_SPECIFIER}|^\\./install\\.ts$` : INSTALL_SPECIFIER
    const installInSelector = install.replaceAll('/', '\\u002f')
    const patterns = [
      ...(existing ? imports.patterns : []),
      ...(realClock ? [] : [realClockImport(specifier), installImport(install)]),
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
          ...(realClock ? [] : [dynamicImport(inSelector), dynamicImport(installInSelector)]),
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
  const plainEntryPoints = entryPoints.filter((file) => !exempt.has(file))
  if (plainEntryPoints.length) {
    blocks.push(block({ files: plainEntryPoints, existing: true, realClock: true }))
  }
  for (const file of withoutThem) {
    blocks.push(block({ files: [file], existing: false, realClock: entryPoints.includes(file) }))
  }
  // A test file installs a clock only through the helpers, which restore it. A dynamic import of
  // the clock module could reach `installClock` unseen, so tests import it statically.
  const testBlock = (files, ignores, sibling) => {
    const install = sibling ? `${INSTALL_SPECIFIER}|^\\./install\\.ts$` : INSTALL_SPECIFIER
    const clockModule = sibling ? `${CLOCK_SPECIFIER}|^\\./clock\\.ts$` : CLOCK_SPECIFIER
    return {
      files,
      ignores,
      rules: {
        'no-restricted-imports': [
          'error',
          {
            patterns: [
              { regex: clockModule, importNames: ['installClock'], message: TEST_INSTALL_MESSAGE },
              { regex: install, message: TEST_INSTALL_MESSAGE },
            ],
          },
        ],
        'no-restricted-syntax': [
          'error',
          dynamicImport(install.replaceAll('/', '\\u002f'), TEST_INSTALL_MESSAGE),
          dynamicImport(clockModule.replaceAll('/', '\\u002f'), TEST_INSTALL_MESSAGE),
        ],
      },
    }
  }
  const timeTests = `${PACKAGE}/src/time/*.test.ts`
  blocks.push(testBlock([ALL_TESTS], [inPackage(CLOCK_TEST), timeTests], false))
  blocks.push(testBlock([timeTests], [inPackage(CLOCK_TEST)], true))
  // Direct timer calls are refused by a dedicated rule ID so disables and flat-config blocks never
  // overlap with BI-055's time-read or install rules.
  const legacyTimers = rule.legacyTimers.map(inPackage)
  blocks.push({
    files: [SOURCES],
    ignores: [...unchecked, ...legacyTimers],
    plugins: { clock: { rules: { 'no-direct-timers': noDirectTimersRule } } },
    rules: { 'clock/no-direct-timers': 'error' },
  })
  return blocks
}
