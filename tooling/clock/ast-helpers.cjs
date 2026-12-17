'use strict'

// Shared ESTree/TSESTree receiver-classification helpers used by both the ESLint rule
// (`tooling/eslint/clock.mjs`) and the standalone timer/socket audit
// (`tooling/clock/timer-legacy-shrinks.cjs`). Both resolve identifier bindings through the
// parser's own `scopeManager` references so module bindings, named function expressions, and
// default parameter initializers are classified identically.

function unwrapExpression(node) {
  let current = node
  while (current) {
    if (
      current.type === 'TSNonNullExpression' ||
      current.type === 'TSAsExpression' ||
      current.type === 'TSSatisfiesExpression' ||
      current.type === 'TSTypeAssertion' ||
      current.type === 'TSInstantiationExpression' ||
      current.type === 'ChainExpression' ||
      current.type === 'ParenthesizedExpression'
    ) {
      current = current.expression
    } else {
      break
    }
  }
  return current
}

/**
 * Resolves a statically known string expression (string literal, template literal with static
 * interpolations, `+` string concatenation, or a single-assignment `const` identifier binding).
 */
function resolveStaticString(refMap, node, visited = new Set()) {
  const unwrapped = unwrapExpression(node)
  if (!unwrapped) return null
  if (unwrapped.type === 'Literal' && typeof unwrapped.value === 'string') return unwrapped.value
  if (unwrapped.type === 'TemplateLiteral') {
    let out = unwrapped.quasis[0]?.value?.cooked ?? ''
    for (let i = 0; i < unwrapped.expressions.length; i += 1) {
      const part = resolveStaticString(refMap, unwrapped.expressions[i], visited)
      if (part === null) return null
      out += part + (unwrapped.quasis[i + 1]?.value?.cooked ?? '')
    }
    return out
  }
  if (unwrapped.type === 'BinaryExpression' && unwrapped.operator === '+') {
    const left = resolveStaticString(refMap, unwrapped.left, visited)
    if (left === null) return null
    const right = resolveStaticString(refMap, unwrapped.right, visited)
    return right === null ? null : left + right
  }
  if (unwrapped.type === 'Identifier' && refMap) {
    const ref = refMap.get(unwrapped)
    const variable = ref?.resolved
    if (!variable || visited.has(variable) || variable.defs.length !== 1) return null
    const def = variable.defs[0]
    if (
      isAmbientDef(def) ||
      def.node?.type !== 'VariableDeclarator' ||
      def.node.id !== def.name ||
      def.parent?.kind !== 'const' ||
      !def.node.init
    ) {
      return null
    }
    visited.add(variable)
    try {
      return resolveStaticString(refMap, def.node.init, visited)
    } finally {
      visited.delete(variable)
    }
  }
  return null
}

function staticPropertyName(node, refMap = null) {
  if (!node.computed && node.property.type === 'Identifier') return node.property.name
  return resolveStaticString(refMap, node.property)
}

function staticPatternKey(prop, refMap = null) {
  if (!prop.computed && prop.key.type === 'Identifier') return prop.key.name
  return resolveStaticString(refMap, prop.key)
}

/** Builds a lookup from each AST `Identifier` node to its `scopeManager` `Reference`. */
function buildReferenceMap(scopeManager) {
  const map = new Map()
  if (!scopeManager) return map
  for (const scope of scopeManager.scopes) {
    for (const ref of scope.references) {
      map.set(ref.identifier, ref)
    }
  }
  return map
}

function isAmbientDef(def) {
  for (let current = def?.node; current; current = current.parent) {
    if (current.declare === true) return true
  }
  for (let current = def?.parent; current; current = current.parent) {
    if (current.declare === true) return true
  }
  return false
}

/** True when `variable` has at least one non-ambient runtime declaration. */
function hasRuntimeBinding(variable) {
  return Boolean(variable && variable.defs.some((def) => !isAmbientDef(def)))
}

function isUnshadowedGlobal(refMap, node, name) {
  const unwrapped = unwrapExpression(node)
  if (!unwrapped || unwrapped.type !== 'Identifier' || unwrapped.name !== name) return false
  const ref = refMap.get(unwrapped)
  if (!ref) return true
  return !hasRuntimeBinding(ref.resolved)
}

function isGlobalObject(refMap, node) {
  const unwrapped = unwrapExpression(node)
  if (
    isUnshadowedGlobal(refMap, unwrapped, 'globalThis') ||
    isUnshadowedGlobal(refMap, unwrapped, 'global')
  ) {
    return true
  }
  if (unwrapped?.type === 'MemberExpression') {
    const prop = staticPropertyName(unwrapped, refMap)
    return (prop === 'globalThis' || prop === 'global') && isGlobalObject(refMap, unwrapped.object)
  }
  return false
}

function isGlobalAbortSignal(refMap, node) {
  const unwrapped = unwrapExpression(node)
  if (isUnshadowedGlobal(refMap, unwrapped, 'AbortSignal')) return true
  return (
    unwrapped?.type === 'MemberExpression' &&
    staticPropertyName(unwrapped, refMap) === 'AbortSignal' &&
    isGlobalObject(refMap, unwrapped.object)
  )
}

/** Classifies a receiver expression as `'global'`, `'abortSignal'`, or `'other'`. */
function classifyReceiver(refMap, node) {
  if (isGlobalObject(refMap, node)) return 'global'
  if (isGlobalAbortSignal(refMap, node)) return 'abortSignal'
  return 'other'
}

module.exports = {
  buildReferenceMap,
  classifyReceiver,
  hasRuntimeBinding,
  isGlobalAbortSignal,
  isGlobalObject,
  isUnshadowedGlobal,
  resolveStaticString,
  staticPatternKey,
  staticPropertyName,
  unwrapExpression,
}
