// ESLint rules that keep intake-server time reads behind the process-wide clock, and its install in
// the entry points, which intake-server/clock-rule.json lists. See
// intake-server/CODE_GUIDELINES.md.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import astHelpers from '../clock/ast-helpers.cjs'

const {
  buildReferenceMap,
  classifyReceiver,
  hasRuntimeBinding,
  resolveStaticString,
  staticPatternKey,
  staticPropertyName,
  unwrapExpression,
} = astHelpers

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
const TIMER_MODULE_EXPORTS = new Set(['setTimeout', 'setInterval', 'scheduler', 'default'])
const TIMER_MODULES = /^(?:node:)?timers(?:\/promises)?$/
const MODULE_BUILTINS = /^(?:node:)?module$/
const PROCESS_BUILTINS = /^(?:node:)?process$/
const TRANSPARENT_PARENTS = new Set([
  'AwaitExpression',
  'TSNonNullExpression',
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSTypeAssertion',
  'TSInstantiationExpression',
  'ChainExpression',
  'ParenthesizedExpression',
])

function isSetImmediateOnlyPattern(pattern, refMap) {
  return (
    pattern?.type === 'ObjectPattern' &&
    pattern.properties.length > 0 &&
    pattern.properties.every(
      (prop) => prop.type === 'Property' && staticPatternKey(prop, refMap) === 'setImmediate',
    )
  )
}

function climbTransparentParents(node) {
  let current = node
  while (current.parent && TRANSPARENT_PARENTS.has(current.parent.type)) {
    current = current.parent
  }
  return current
}

/**
 * Local ESLint rule (`clock/no-direct-timers`) refusing direct `setTimeout`, `setInterval`,
 * `globalThis.setTimeout`/`setInterval`, `AbortSignal.timeout`, destructuring (including nested)
 * from those globals, and runtime timer imports/re-exports from `node:timers`/`timers` (including
 * `/promises`), while allowing `setImmediate`, type-only imports/exports, shadowed local bindings,
 * and member `.setTimeout()` calls (tracked separately in `socketTimeouts`).
 */
export const noDirectTimersRule = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const reported = new Set()
    const refMap = buildReferenceMap(context.sourceCode.scopeManager)
    const reportGlobalRef = (ref) => {
      if (ref.isValueReference === false) return
      const id = ref.identifier
      if (id.parent?.type === 'TSTypeQuery' || reported.has(id)) return
      reported.add(id)
      context.report({ node: id, message: TIMER_MESSAGE })
    }
    const walkObjectPattern = (pattern, receiverKind) => {
      if (!pattern || pattern.type !== 'ObjectPattern' || receiverKind === 'other') return
      for (const prop of pattern.properties) {
        if (prop.type !== 'Property') continue
        const key = staticPatternKey(prop, refMap)
        if (
          (receiverKind === 'global' && TIMER_GLOBALS.has(key)) ||
          (receiverKind === 'abortSignal' && key === 'timeout')
        ) {
          context.report({ node: prop, message: TIMER_MESSAGE })
          continue
        }
        const value = prop.value?.type === 'AssignmentPattern' ? prop.value.left : prop.value
        if (value?.type === 'ObjectPattern' && receiverKind === 'global') {
          if (key === 'globalThis' || key === 'global') walkObjectPattern(value, 'global')
          else if (key === 'AbortSignal') walkObjectPattern(value, 'abortSignal')
        }
      }
    }
    const checkDestructuring = (pattern, source) => {
      if (!pattern || pattern.type !== 'ObjectPattern' || !source) return
      walkObjectPattern(pattern, classifyReceiver(refMap, source))
    }
    const isImportFrom = (def, pattern) =>
      def.type === 'ImportBinding' &&
      def.parent?.type === 'ImportDeclaration' &&
      typeof def.parent.source.value === 'string' &&
      pattern.test(def.parent.source.value)

    const importedName = (spec) =>
      spec.imported.type === 'Identifier' ? spec.imported.name : spec.imported.value

    const isModuleNamespace = (node, visited = new Set()) => {
      const unwrapped = unwrapExpression(node)
      if (!unwrapped || unwrapped.type !== 'Identifier') return false
      const variable = refMap.get(unwrapped)?.resolved
      if (!variable || visited.has(variable) || variable.defs.length !== 1) return false
      const def = variable.defs[0]
      if (
        isImportFrom(def, MODULE_BUILTINS) &&
        (def.node?.type === 'ImportDefaultSpecifier' ||
          def.node?.type === 'ImportNamespaceSpecifier')
      ) {
        return true
      }
      if (
        def.node?.type === 'VariableDeclarator' &&
        def.node.id === def.name &&
        def.parent?.kind === 'const' &&
        def.node.init
      ) {
        visited.add(variable)
        try {
          return isModuleNamespace(def.node.init, visited)
        } finally {
          visited.delete(variable)
        }
      }
      return false
    }

    const destructuredPropertyName = (def) => {
      if (def.node?.type !== 'VariableDeclarator' || def.parent?.kind !== 'const' || !def.node.init)
        return null
      const parent = def.name?.parent
      if (
        parent?.type === 'Property' &&
        parent.value === def.name &&
        parent.parent?.type === 'ObjectPattern' &&
        parent.parent === def.node.id
      ) {
        return { key: staticPatternKey(parent, refMap), init: def.node.init }
      }
      return null
    }

    const isCreateRequireFn = (node, visited = new Set()) => {
      const unwrapped = unwrapExpression(node)
      if (!unwrapped) return false
      if (unwrapped.type === 'Identifier') {
        const variable = refMap.get(unwrapped)?.resolved
        if (!variable || visited.has(variable) || variable.defs.length !== 1) return false
        const def = variable.defs[0]
        if (
          isImportFrom(def, MODULE_BUILTINS) &&
          def.node?.type === 'ImportSpecifier' &&
          importedName(def.node) === 'createRequire'
        ) {
          return true
        }
        const destructured = destructuredPropertyName(def)
        if (destructured && destructured.key === 'createRequire') {
          visited.add(variable)
          try {
            return isModuleNamespace(destructured.init, visited)
          } finally {
            visited.delete(variable)
          }
        }
        if (
          def.node?.type === 'VariableDeclarator' &&
          def.node.id === def.name &&
          def.parent?.kind === 'const' &&
          def.node.init
        ) {
          visited.add(variable)
          try {
            return isCreateRequireFn(def.node.init, visited)
          } finally {
            visited.delete(variable)
          }
        }
        return false
      }
      if (
        unwrapped.type === 'MemberExpression' &&
        staticPropertyName(unwrapped, refMap) === 'createRequire'
      ) {
        return isModuleNamespace(unwrapped.object, visited)
      }
      return false
    }

    const isProcessObject = (node, visited = new Set()) => {
      const unwrapped = unwrapExpression(node)
      if (!unwrapped) return false
      if (unwrapped.type === 'Identifier' && unwrapped.name === 'process') {
        const ref = refMap.get(unwrapped)
        if (!ref?.resolved || !hasRuntimeBinding(ref.resolved)) return true
        if (visited.has(ref.resolved) || ref.resolved.defs.length !== 1) return false
        const def = ref.resolved.defs[0]
        return (
          isImportFrom(def, PROCESS_BUILTINS) &&
          (def.node?.type === 'ImportDefaultSpecifier' ||
            def.node?.type === 'ImportNamespaceSpecifier')
        )
      }
      if (unwrapped.type === 'MemberExpression') {
        return (
          staticPropertyName(unwrapped, refMap) === 'process' &&
          classifyReceiver(refMap, unwrapped.object) === 'global'
        )
      }
      return false
    }

    const isRequireLoader = (node, visited = new Set()) => {
      const unwrapped = unwrapExpression(node)
      if (!unwrapped) return false
      if (unwrapped.type === 'CallExpression' && isCreateRequireFn(unwrapped.callee, visited)) {
        return true
      }
      if (
        unwrapped.type === 'MemberExpression' &&
        staticPropertyName(unwrapped, refMap) === 'getBuiltinModule' &&
        isProcessObject(unwrapped.object, visited)
      ) {
        return true
      }
      if (unwrapped.type === 'Identifier') {
        const variable = refMap.get(unwrapped)?.resolved
        if (!variable || visited.has(variable) || variable.defs.length !== 1) return false
        const def = variable.defs[0]
        if (
          isImportFrom(def, PROCESS_BUILTINS) &&
          def.node?.type === 'ImportSpecifier' &&
          importedName(def.node) === 'getBuiltinModule'
        ) {
          return true
        }
        const destructured = destructuredPropertyName(def)
        if (destructured && destructured.key === 'getBuiltinModule') {
          visited.add(variable)
          try {
            return isProcessObject(destructured.init, visited)
          } finally {
            visited.delete(variable)
          }
        }
        if (
          def.node?.type === 'VariableDeclarator' &&
          def.node.id === def.name &&
          def.parent?.kind === 'const' &&
          def.node.init
        ) {
          visited.add(variable)
          try {
            return isRequireLoader(def.node.init, visited)
          } finally {
            visited.delete(variable)
          }
        }
      }
      return false
    }

    const isNamespaceOnlySetImmediate = (spec) => {
      const [variable] = context.sourceCode.getDeclaredVariables(spec)
      if (!variable) return false
      const valueRefs = variable.references.filter((ref) => ref.isValueReference !== false)
      if (valueRefs.length === 0) return false
      return valueRefs.every((ref) => isSetImmediateOnlyAccess(ref.identifier))
    }
    const isSetImmediateOnlyAccess = (node) => {
      const expr = climbTransparentParents(node)
      const holder = expr.parent
      if (holder?.type === 'MemberExpression' && holder.object === expr) {
        const prop = staticPropertyName(holder, refMap)
        if (prop === 'setImmediate') return true
        if (
          prop === 'then' &&
          holder.parent?.type === 'CallExpression' &&
          holder.parent.callee === holder
        ) {
          const callback = unwrapExpression(holder.parent.arguments[0])
          if (
            callback?.type === 'ArrowFunctionExpression' &&
            callback.params.length === 1 &&
            isSetImmediateOnlyPattern(callback.params[0], refMap)
          ) {
            return true
          }
        }
      }
      const pattern =
        holder?.type === 'VariableDeclarator' && holder.init === expr
          ? holder.id
          : holder?.type === 'AssignmentExpression' && holder.right === expr
            ? holder.left
            : null
      return isSetImmediateOnlyPattern(pattern, refMap)
    }
    return {
      'Program:exit'(program) {
        const scope = context.sourceCode.getScope(program)
        for (const ref of scope.through) {
          if (TIMER_GLOBALS.has(ref.identifier.name)) reportGlobalRef(ref)
        }
        for (const current of context.sourceCode.scopeManager?.scopes ?? [scope]) {
          for (const variable of current.variables) {
            if (!hasRuntimeBinding(variable) && TIMER_GLOBALS.has(variable.name)) {
              for (const ref of variable.references) reportGlobalRef(ref)
            }
          }
        }
      },
      MemberExpression(node) {
        const prop = staticPropertyName(node, refMap)
        const receiver = classifyReceiver(refMap, node.object)
        if (
          (receiver === 'global' && TIMER_GLOBALS.has(prop)) ||
          (receiver === 'abortSignal' && prop === 'timeout')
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
      AssignmentPattern(node) {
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
            if (TIMER_MODULE_EXPORTS.has(imported))
              context.report({ node: spec, message: TIMER_MESSAGE })
          } else if (spec.type === 'ImportNamespaceSpecifier') {
            if (!isNamespaceOnlySetImmediate(spec))
              context.report({ node: spec, message: TIMER_MESSAGE })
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
          if (TIMER_MODULE_EXPORTS.has(local))
            context.report({ node: spec, message: TIMER_MESSAGE })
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
      CallExpression(node) {
        if (!isRequireLoader(node.callee)) return
        const specifier = resolveStaticString(refMap, node.arguments[0])
        if (specifier === null || !TIMER_MODULES.test(specifier)) return
        if (isSetImmediateOnlyAccess(node)) return
        context.report({ node, message: TIMER_MESSAGE })
      },
      ImportExpression(node) {
        const specifier = resolveStaticString(refMap, node.source)
        if (specifier === null || !TIMER_MODULES.test(specifier)) return
        if (isSetImmediateOnlyAccess(node)) return
        context.report({ node, message: TIMER_MESSAGE })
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
