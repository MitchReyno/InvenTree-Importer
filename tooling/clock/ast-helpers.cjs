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

function staticPropertyName(node) {
  if (!node.computed && node.property.type === 'Identifier') return node.property.name
  const prop = unwrapExpression(node.property)
  if (prop?.type === 'Literal' && typeof prop.value === 'string') return prop.value
  if (prop?.type === 'TemplateLiteral' && prop.expressions.length === 0)
    return prop.quasis[0]?.value?.cooked ?? null
  return null
}

function staticPatternKey(prop) {
  if (!prop.computed && prop.key.type === 'Identifier') return prop.key.name
  const key = unwrapExpression(prop.key)
  if (key?.type === 'Literal' && typeof key.value === 'string') return key.value
  if (key?.type === 'TemplateLiteral' && key.expressions.length === 0)
    return key.quasis[0]?.value?.cooked ?? null
  return null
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
    const prop = staticPropertyName(unwrapped)
    return (prop === 'globalThis' || prop === 'global') && isGlobalObject(refMap, unwrapped.object)
  }
  return false
}

function isGlobalAbortSignal(refMap, node) {
  const unwrapped = unwrapExpression(node)
  if (isUnshadowedGlobal(refMap, unwrapped, 'AbortSignal')) return true
  return (
    unwrapped?.type === 'MemberExpression' &&
    staticPropertyName(unwrapped) === 'AbortSignal' &&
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
  staticPatternKey,
  staticPropertyName,
  unwrapExpression,
}
