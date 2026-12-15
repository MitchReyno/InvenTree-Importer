'use strict'

// Shared ESTree/TSESTree receiver-classification helpers used by both the ESLint rule
// (`tooling/eslint/clock.mjs`) and the standalone timer/socket audit
// (`tooling/clock/timer-legacy-shrinks.cjs`) so both tools agree on every wrapper, nested
// destructuring and shadowed binding.

function unwrapExpression(node) {
  let current = node
  while (current) {
    if (
      current.type === 'TSNonNullExpression' ||
      current.type === 'TSAsExpression' ||
      current.type === 'TSSatisfiesExpression' ||
      current.type === 'TSTypeAssertion' ||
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

function isUnshadowedGlobal(scope, node, name) {
  const unwrapped = unwrapExpression(node)
  if (!unwrapped || unwrapped.type !== 'Identifier' || unwrapped.name !== name) return false
  for (let current = scope; current; current = current.upper) {
    const variable = current.set.get(name)
    if (variable) return variable.defs.length === 0
  }
  return true
}

function isGlobalObject(scope, node) {
  const unwrapped = unwrapExpression(node)
  if (
    isUnshadowedGlobal(scope, unwrapped, 'globalThis') ||
    isUnshadowedGlobal(scope, unwrapped, 'global')
  ) {
    return true
  }
  if (unwrapped?.type === 'MemberExpression') {
    const prop = staticPropertyName(unwrapped)
    return (prop === 'globalThis' || prop === 'global') && isGlobalObject(scope, unwrapped.object)
  }
  return false
}

function isGlobalAbortSignal(scope, node) {
  const unwrapped = unwrapExpression(node)
  if (isUnshadowedGlobal(scope, unwrapped, 'AbortSignal')) return true
  return (
    unwrapped?.type === 'MemberExpression' &&
    staticPropertyName(unwrapped) === 'AbortSignal' &&
    isGlobalObject(scope, unwrapped.object)
  )
}

/** Classifies a receiver expression as `'global'`, `'abortSignal'`, or `'other'`. */
function classifyReceiver(scope, node) {
  if (isGlobalObject(scope, node)) return 'global'
  if (isGlobalAbortSignal(scope, node)) return 'abortSignal'
  return 'other'
}

module.exports = {
  classifyReceiver,
  isGlobalAbortSignal,
  isGlobalObject,
  isUnshadowedGlobal,
  staticPatternKey,
  staticPropertyName,
  unwrapExpression,
}
