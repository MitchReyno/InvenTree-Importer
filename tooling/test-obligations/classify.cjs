'use strict'

// The class of a source file, read from its top-level statements with the TypeScript parser.
// See TESTING.md, "What a change ships".

const ts = require('typescript')

/** Parses a source file. Throws, naming the file, when it has a syntax error. */
function parse(text, fileName) {
  const kind = fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind)
  const [problem] = source.parseDiagnostics
  if (problem) {
    const { line } = source.getLineAndCharacterOfPosition(problem.start)
    const message = ts.flattenDiagnosticMessageText(problem.messageText, ' ')
    throw new Error(`${fileName}:${line + 1}: does not parse: ${message}`)
  }
  return source
}

const WRAPPERS = new Set([
  ts.SyntaxKind.ParenthesizedExpression,
  ts.SyntaxKind.AsExpression,
  ts.SyntaxKind.SatisfiesExpression,
  ts.SyntaxKind.NonNullExpression,
  ts.SyntaxKind.TypeAssertionExpression,
])

/** An expression without its parentheses and type wrappers. */
function unwrapped(expression) {
  let inner = expression
  while (inner && WRAPPERS.has(inner.kind)) {
    inner = inner.expression
  }
  return inner
}

/** Whether an expression is itself a function or a class, under parentheses and type wrappers. */
function definesCode(expression) {
  const inner = unwrapped(expression)
  return (
    inner !== undefined &&
    (ts.isArrowFunction(inner) || ts.isFunctionExpression(inner) || ts.isClassExpression(inner))
  )
}

function isDeclared(statement) {
  return (ts.getCombinedModifierFlags(statement) & ts.ModifierFlags.Ambient) !== 0
}

const TYPE_ONLY = new Set([
  ts.SyntaxKind.ImportDeclaration,
  ts.SyntaxKind.ImportEqualsDeclaration,
  ts.SyntaxKind.ExportDeclaration,
  ts.SyntaxKind.InterfaceDeclaration,
  ts.SyntaxKind.TypeAliasDeclaration,
  ts.SyntaxKind.EnumDeclaration,
  ts.SyntaxKind.EmptyStatement,
])

/** Whether one top-level statement makes its file logic. */
function isLogic(statement) {
  if (TYPE_ONLY.has(statement.kind) || isDeclared(statement)) {
    return false
  }
  // A directive such as 'use client'.
  if (ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression)) {
    return false
  }
  if (ts.isExportAssignment(statement)) {
    return definesCode(statement.expression)
  }
  if (ts.isVariableStatement(statement)) {
    const isConst = (statement.declarationList.flags & ts.NodeFlags.Const) !== 0
    return (
      !isConst ||
      statement.declarationList.declarations.some((declaration) =>
        definesCode(declaration.initializer),
      )
    )
  }
  return true
}

const LITERALS = new Set([
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NumericLiteral,
  ts.SyntaxKind.BigIntLiteral,
  ts.SyntaxKind.TrueKeyword,
  ts.SyntaxKind.FalseKeyword,
  ts.SyntaxKind.NullKeyword,
])

/** The one expression a function returns or runs, or undefined when it does more. */
function onlyExpression(body) {
  if (!ts.isBlock(body)) {
    return body
  }
  const [statement] = body.statements
  const single =
    body.statements.length === 1 &&
    (ts.isReturnStatement(statement) || ts.isExpressionStatement(statement))
  return single ? statement.expression : undefined
}

/** The names a file imports: its `functions`, by any form, and its whole-module `namespaces`. */
function importedNames(statements) {
  const functions = new Set()
  const namespaces = new Set()
  for (const { importClause } of statements.filter(ts.isImportDeclaration)) {
    if (importClause?.name) {
      functions.add(importClause.name.text)
    }
    const bindings = importClause?.namedBindings
    if (bindings && ts.isNamespaceImport(bindings)) {
      namespaces.add(bindings.name.text)
    }
    if (bindings && ts.isNamedImports(bindings)) {
      bindings.elements.forEach(({ name }) => functions.add(name.text))
    }
  }
  return { functions, namespaces }
}

/** Whether a constant is a React context the file makes, whatever its default. */
function isContext({ name, initializer }, imported) {
  const call = unwrapped(initializer)
  return (
    ts.isIdentifier(name) &&
    call !== undefined &&
    ts.isCallExpression(call) &&
    ts.isIdentifier(call.expression) &&
    call.expression.text === 'createContext' &&
    imported.functions.has('createContext')
  )
}

/** The names of the React contexts a file makes with top-level constants. */
function contextNames(statements, imported) {
  return new Set(
    statements
      .filter(ts.isVariableStatement)
      .filter(({ declarationList }) => (declarationList.flags & ts.NodeFlags.Const) !== 0)
      .flatMap(({ declarationList }) => [...declarationList.declarations])
      .filter((declaration) => isContext(declaration, imported))
      .map(({ name }) => name.text),
  )
}

/**
 * Whether a function only calls an imported one, with its own parameters and literals, or only
 * reads one of the file's own React contexts.
 */
function forwards(definition, imported) {
  const { body, parameters } = definition
  if (!body || parameters.some(({ name, initializer }) => !ts.isIdentifier(name) || initializer)) {
    return false
  }
  let call = unwrapped(onlyExpression(body))
  while (call && ts.isAwaitExpression(call)) {
    call = unwrapped(call.expression)
  }
  // An optional chain may skip the call, which is a decision.
  if (!call || !ts.isCallExpression(call) || ts.isOptionalChain(call)) {
    return false
  }
  const own = new Set(parameters.map(({ name }) => name.text))
  // A named function expression's name hides an import of the same name.
  const hidden = new Set([...own, definition.name?.text])
  const callee = call.expression
  const [target, names] = ts.isPropertyAccessExpression(callee)
    ? [callee.expression, imported.namespaces]
    : [callee, imported.functions]
  const readsContext = target === callee && target.text === 'useContext'
  return (
    ts.isIdentifier(target) &&
    names.has(target.text) &&
    !hidden.has(target.text) &&
    call.arguments.every((argument) => {
      const value = ts.isSpreadElement(argument) ? argument.expression : argument
      return (
        LITERALS.has(value.kind) ||
        (ts.isIdentifier(value) &&
          (own.has(value.text) || (readsContext && imported.contexts.has(value.text))))
      )
    })
  )
}

/** Whether a statement only names types: an interface, an alias, or an export of types alone. */
function declaresTypes(statement) {
  if (ts.isExportDeclaration(statement)) {
    const { exportClause, isTypeOnly } = statement
    const named = exportClause !== undefined && ts.isNamedExports(exportClause)
    return isTypeOnly || (named && exportClause.elements.every((element) => element.isTypeOnly))
  }
  return ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)
}

/** Whether a statement gives a forwarding file nothing of its own to test. */
function onlyForwards(statement, imported) {
  if (ts.isFunctionDeclaration(statement)) {
    // An overload's signature has no body; its implementation is read.
    return !statement.body || forwards(statement, imported)
  }
  const isForwarder = (expression) => {
    const value = unwrapped(expression)
    return definesCode(value) && !ts.isClassExpression(value) && forwards(value, imported)
  }
  if (ts.isExportAssignment(statement)) {
    return isForwarder(statement.expression)
  }
  if (ts.isVariableStatement(statement)) {
    const { declarations, flags } = statement.declarationList
    return (
      (flags & ts.NodeFlags.Const) !== 0 &&
      declarations.every(
        ({ name, initializer }) =>
          ts.isIdentifier(name) &&
          initializer &&
          (LITERALS.has(unwrapped(initializer).kind) ||
            isForwarder(initializer) ||
            imported.contexts.has(name.text)),
      )
    )
  }
  return ts.isImportDeclaration(statement) || declaresTypes(statement)
}

/** The tag and attributes of a JSX element, or undefined for any other node. */
function openingOf(node) {
  if (ts.isJsxElement(node)) {
    return node.openingElement
  }
  return ts.isJsxSelfClosingElement(node) ? node : undefined
}

/** Whether an attribute is a fixed value. A handler or a ref is behaviour, whatever it names. */
function isFixedAttribute(attribute, names) {
  if (!ts.isJsxAttribute(attribute)) {
    return false
  }
  const { initializer, name } = attribute
  if (/^(?:on[A-Z]|(?:ref|action|formAction)$)/.test(name.getText())) {
    return false
  }
  return !initializer || isFixed(initializer, names)
}

/** Whether a call only repeats markup over one of the file's own arrays: `ROWS.map((row) => …)`. */
function isFixedList(call, { lists, values }) {
  const [callback, ...rest] = call.arguments
  if (
    !ts.isPropertyAccessExpression(call.expression) ||
    call.expression.name.text !== 'map' ||
    !ts.isIdentifier(call.expression.expression) ||
    !lists.has(call.expression.expression.text) ||
    rest.length > 0 ||
    !callback ||
    !ts.isArrowFunction(callback) ||
    callback.parameters.some(({ name, initializer }) => !ts.isIdentifier(name) || initializer)
  ) {
    return false
  }
  const own = callback.parameters.map(({ name }) => name.text)
  const body = onlyExpression(callback.body)
  return body !== undefined && isFixed(body, { lists, values: new Set([...values, ...own]) })
}

/** Whether an expression is the same on every render: literals, constants, imports and JSX. */
function isFixed(expression, names) {
  const node = unwrapped(expression)
  const every = (nodes) => nodes.every((inner) => isFixed(inner, names))
  if (LITERALS.has(node.kind) || ts.isJsxText(node)) {
    return true
  }
  if (ts.isIdentifier(node)) {
    return names.values.has(node.text)
  }
  if (ts.isJsxExpression(node)) {
    // An empty one holds a comment.
    return !node.dotDotDotToken && (!node.expression || isFixed(node.expression, names))
  }
  if (ts.isPropertyAccessExpression(node)) {
    return isFixed(node.expression, names)
  }
  if (ts.isElementAccessExpression(node)) {
    return every([node.expression, node.argumentExpression])
  }
  if (ts.isArrayLiteralExpression(node)) {
    return every([...node.elements])
  }
  if (ts.isCallExpression(node)) {
    return isFixedList(node, names)
  }
  if (ts.isJsxFragment(node)) {
    return every([...node.children])
  }
  const opening = openingOf(node)
  return (
    opening !== undefined &&
    opening.attributes.properties.every((attribute) => isFixedAttribute(attribute, names)) &&
    (!ts.isJsxElement(node) || every([...node.children]))
  )
}

/** Whether an expression is a styled component whose styles are fixed, such as styled.div`…`. */
function isFixedStyle(expression, names) {
  if (!ts.isTaggedTemplateExpression(expression)) {
    return false
  }
  const { tag, template } = expression
  const base = ts.isPropertyAccessExpression(tag) || ts.isCallExpression(tag) ? tag.expression : tag
  return (
    (!ts.isCallExpression(tag) || tag.arguments.every(ts.isIdentifier)) &&
    ts.isIdentifier(base) &&
    base.text === 'styled' &&
    names.values.has('styled') &&
    (!ts.isTemplateExpression(template) ||
      template.templateSpans.every((span) => isFixed(span.expression, names)))
  )
}

/** Whether a function is a component that takes nothing and always returns the same markup. */
function isFixedComponent(statement, names) {
  const { asteriskToken, body, modifiers = [], name, parameters } = statement
  const returned = body && onlyExpression(body)
  return (
    name !== undefined &&
    /^[A-Z]/.test(name.text) &&
    parameters.length === 0 &&
    !asteriskToken &&
    !modifiers.some(({ kind }) => kind === ts.SyntaxKind.AsyncKeyword) &&
    returned !== undefined &&
    ts.isReturnStatement(body.statements[0]) &&
    isFixed(returned, names)
  )
}

/** Whether a file is only markup that never changes: such components, with constants and styles. */
function isMarkup(statements, imported) {
  const constants = statements
    .filter(ts.isVariableStatement)
    .filter(({ declarationList }) => (declarationList.flags & ts.NodeFlags.Const) !== 0)
    .flatMap(({ declarationList }) => [...declarationList.declarations])
    .filter(({ initializer, name }) => ts.isIdentifier(name) && initializer)
  const lists = constants.filter(({ initializer }) =>
    ts.isArrayLiteralExpression(unwrapped(initializer)),
  )
  const names = {
    lists: new Set(lists.map(({ name }) => name.text)),
    values: new Set([
      ...imported.functions,
      ...imported.namespaces,
      ...constants.map(({ name }) => name.text),
    ]),
  }
  return statements.every((statement) => {
    if (ts.isFunctionDeclaration(statement)) {
      return isFixedComponent(statement, names)
    }
    if (ts.isVariableStatement(statement)) {
      return statement.declarationList.declarations.every(
        (declaration) =>
          constants.includes(declaration) &&
          (isFixed(declaration.initializer, names) || isFixedStyle(declaration.initializer, names)),
      )
    }
    // An import with no names runs a file for what it does.
    return ts.isImportDeclaration(statement)
      ? statement.importClause !== undefined
      : declaresTypes(statement)
  })
}

/**
 * `logic` when the file has a top-level function or class, a `const` initialized by one, or a
 * statement that runs; `declarations` otherwise. A `const` initialized by a call is declarations
 * whatever the call does: the rule is about syntax.
 *
 * `forwarding` is a file with functions that each make one call to an import, with their own
 * parameters and literals, and besides them only imports, types and literal constants. A React
 * context the file makes, and a hook that only reads it, count too. Anything else, such as state
 * the file keeps, leaves it logic.
 *
 * `markup` is a file whose components take nothing and always return the same JSX, such as a
 * loading skeleton. A prop, a hook, a condition, an event handler or a style that reads props
 * leaves it logic.
 */
function classOf(text, fileName) {
  const { statements } = parse(text, fileName)
  if (!statements.some(isLogic)) {
    return 'declarations'
  }
  const names = importedNames(statements)
  const imported = { ...names, contexts: contextNames(statements, names) }
  if (statements.every((statement) => onlyForwards(statement, imported))) {
    return 'forwarding'
  }
  return isMarkup(statements, names) ? 'markup' : 'logic'
}

/**
 * Whether everything a file exports, types aside, is declared as `export function register…`.
 * Any other export, even of a constant, says no, so the file keeps its unit test.
 */
function exportsOnlyRegisters(text, fileName) {
  const has = (statement, flag) => (ts.getCombinedModifierFlags(statement) & flag) !== 0
  const exporting = parse(text, fileName).statements.filter(
    (statement) =>
      !declaresTypes(statement) &&
      (ts.isExportAssignment(statement) ||
        ts.isExportDeclaration(statement) ||
        has(statement, ts.ModifierFlags.Export)),
  )
  return (
    exporting.length > 0 &&
    exporting.every(
      (statement) =>
        ts.isFunctionDeclaration(statement) &&
        !has(statement, ts.ModifierFlags.Default) &&
        statement.name.text.startsWith('register'),
    )
  )
}

module.exports = { classOf, exportsOnlyRegisters, parse }
