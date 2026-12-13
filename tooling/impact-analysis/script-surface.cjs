'use strict'

// A TypeScript or JavaScript module's public surface, read from the compiler's syntax tree: the
// names other modules can import (`default` included), the local declarations exported under
// another name, and the modules re-exported whole. Used only for changed files.

const { compiler } = require('./script-resolver.cjs')

function hasModifier(node, kind) {
  return (node.modifiers ?? []).some((modifier) => modifier.kind === kind)
}

function bindingNames(ts, name, names) {
  if (ts.isIdentifier(name)) {
    names.push(name.text)
    return
  }
  for (const element of name.elements) {
    if (!ts.isOmittedExpression(element)) {
      bindingNames(ts, element.name, names)
    }
  }
}

/** `module.exports` or `exports`, optionally followed by `.name`. */
function commonJsTarget(ts, node) {
  const isModuleExports = (expression) =>
    ts.isPropertyAccessExpression(expression) &&
    ts.isIdentifier(expression.expression) &&
    expression.expression.text === 'module' &&
    expression.name.text === 'exports'
  const isExportsObject = (expression) =>
    isModuleExports(expression) || (ts.isIdentifier(expression) && expression.text === 'exports')
  if (isModuleExports(node)) {
    return { whole: true }
  }
  if (ts.isPropertyAccessExpression(node) && isExportsObject(node.expression)) {
    return { whole: false, name: node.name.text }
  }
  return null
}

function declarationSurface(ts, statement, surface) {
  if (!hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
    return
  }
  const typeOnly = ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)
  if (hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) {
    surface.names.add('default')
    if (!typeOnly) {
      surface.runtime.add('default')
    }
    if (statement.name) {
      surface.aliases.set(statement.name.text, ['default'])
    }
    return
  }
  if (ts.isVariableStatement(statement)) {
    const names = []
    statement.declarationList.declarations.forEach((declaration) =>
      bindingNames(ts, declaration.name, names),
    )
    names.forEach((name) => {
      surface.names.add(name)
      surface.runtime.add(name)
    })
  } else if (statement.name && ts.isIdentifier(statement.name)) {
    surface.names.add(statement.name.text)
    if (!typeOnly) {
      surface.runtime.add(statement.name.text)
    }
  }
}

function exportDeclarationSurface(ts, statement, surface) {
  const source = statement.moduleSpecifier?.text
  if (!statement.exportClause) {
    surface.stars.add(source)
    if (!statement.isTypeOnly) {
      surface.runtimeStars.add(source)
    }
    return
  }
  if (ts.isNamespaceExport(statement.exportClause)) {
    surface.names.add(statement.exportClause.name.text)
    if (!statement.isTypeOnly) {
      surface.runtime.add(statement.exportClause.name.text)
    }
    return
  }
  for (const element of statement.exportClause.elements) {
    const exported = element.name.text
    surface.names.add(exported)
    if (!statement.isTypeOnly && !element.isTypeOnly) {
      surface.runtime.add(exported)
    }
    const local = element.propertyName?.text
    if (local && local !== exported && !source) {
      surface.aliases.set(local, [...(surface.aliases.get(local) ?? []), exported])
    }
  }
}

function commonJsSurface(ts, statement, surface) {
  if (!ts.isExpressionStatement(statement) || !ts.isBinaryExpression(statement.expression)) {
    return
  }
  const assignment = statement.expression
  if (assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken) {
    return
  }
  const target = commonJsTarget(ts, assignment.left)
  if (!target) {
    return
  }
  if (!target.whole) {
    surface.names.add(target.name)
    surface.runtime.add(target.name)
    return
  }
  // Node gives an ES importer the whole `module.exports` value as its default export.
  surface.names.add('default')
  surface.runtime.add('default')
  if (!ts.isObjectLiteralExpression(assignment.right)) {
    return
  }
  for (const property of assignment.right.properties) {
    if (!property.name || !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) {
      continue
    }
    const exported = property.name.text
    surface.names.add(exported)
    surface.runtime.add(exported)
    const value = ts.isPropertyAssignment(property) ? property.initializer : null
    if (value && ts.isIdentifier(value) && value.text !== exported) {
      surface.aliases.set(value.text, [...(surface.aliases.get(value.text) ?? []), exported])
    }
  }
}

/**
 * `{ names, runtime, aliases, stars, runtimeStars, statements }`: importable names, those that
 * exist at run time (not type-only), local name to exported names, the specifiers of
 * `export * from` statements and those of them that are not `export type *`, and each
 * `export { ... }` statement's text with the names it exports.
 */
function scriptSurface(path, text) {
  const ts = compiler()
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
  const surface = {
    names: new Set(),
    runtime: new Set(),
    aliases: new Map(),
    stars: new Set(),
    runtimeStars: new Set(),
    statements: new Map(),
  }
  for (const statement of file.statements) {
    if (ts.isExportDeclaration(statement)) {
      const before = new Set(surface.names)
      exportDeclarationSurface(ts, statement, surface)
      const declared = [...surface.names].filter((name) => !before.has(name))
      surface.statements.set(statement.getText(file), declared)
    } else if (ts.isExportAssignment(statement)) {
      surface.names.add('default')
      surface.runtime.add('default')
    } else {
      declarationSurface(ts, statement, surface)
      commonJsSurface(ts, statement, surface)
    }
  }
  return surface
}

module.exports = { scriptSurface }
