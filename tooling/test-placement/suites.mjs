const suites = new Set(['describe', 'suite'])
const cases = new Set(['test', 'it'])
const modifiers = new Set(['skip', 'only', 'todo'])
/** A file is on one runner; while packages move to Vitest, either may be the one. */
function isRunner(source) {
  return source === 'node:test' || source === 'vitest'
}

function callOf(id) {
  let target = id
  if (
    id.parent.type === 'MemberExpression' &&
    id.parent.object === id &&
    !id.parent.computed &&
    modifiers.has(id.parent.property.name)
  ) {
    target = id.parent
  }
  return target.parent.type === 'CallExpression' && target.parent.callee === target
    ? target.parent
    : null
}

function insideSuite(node, callbacks) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (callbacks.has(parent)) {
      return true
    }
  }
  return false
}

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      binding:
        'Use unrenamed named imports from one test runner, node:test or vitest. Reserve describe, suite, test and it for those imports.',
      outside: 'Call test or it directly inside a describe or suite callback.',
    },
  },
  create(context) {
    const callbacks = new Set()
    const caseUses = []
    const binding = (node) => context.report({ node, messageId: 'binding' })
    const imported = new Set()
    return {
      ImportDeclaration(node) {
        if (!isRunner(node.source.value)) {
          return
        }
        imported.add(node.source.value)
        if (imported.size > 1) {
          binding(node)
        }
        for (const specifier of node.specifiers) {
          if (
            specifier.type !== 'ImportSpecifier' ||
            specifier.imported.name !== specifier.local.name
          ) {
            binding(specifier)
            continue
          }
          const name = specifier.local.name
          const [variable] = context.sourceCode.getDeclaredVariables(specifier)
          for (const { identifier } of variable.references) {
            if (cases.has(name)) {
              caseUses.push(identifier)
            }
            if (suites.has(name)) {
              const callback = callOf(identifier)?.arguments.at(-1)
              if (
                callback &&
                ['FunctionExpression', 'ArrowFunctionExpression'].includes(callback.type)
              ) {
                callbacks.add(callback)
              }
            }
          }
        }
      },
      ImportExpression(node) {
        if (isRunner(node.source.value)) {
          binding(node)
        }
      },
      CallExpression(node) {
        if (node.callee.name === 'require' && isRunner(node.arguments[0]?.value)) {
          binding(node)
        }
      },
      'Program:exit'() {
        for (const scope of context.sourceCode.scopeManager.scopes) {
          for (const variable of scope.variables) {
            if (!suites.has(variable.name) && !cases.has(variable.name)) {
              continue
            }
            for (const def of variable.defs) {
              if (def.type !== 'ImportBinding' || !isRunner(def.parent.source.value)) {
                binding(def.name)
              }
            }
          }
        }
        for (const node of caseUses) {
          if (!callOf(node) || !insideSuite(node, callbacks)) {
            context.report({ node, messageId: 'outside' })
          }
        }
      },
    }
  },
}
