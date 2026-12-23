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

/** Whether a function only calls another by name, with its own parameters and literals. */
function forwards(definition) {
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
  // A function of the module or one it imports, or a member of a namespace it imports.
  const callee = ts.isPropertyAccessExpression(call.expression)
    ? call.expression.expression
    : call.expression
  return (
    ts.isIdentifier(callee) &&
    !own.has(callee.text) &&
    call.arguments.every((argument) => {
      const value = ts.isSpreadElement(argument) ? argument.expression : argument
      return LITERALS.has(value.kind) || (ts.isIdentifier(value) && own.has(value.text))
    })
  )
}

/** Whether a statement that makes its file logic holds only functions that forward. */
function onlyForwards(statement) {
  if (ts.isFunctionDeclaration(statement)) {
    return forwards(statement)
  }
  if (ts.isExportAssignment(statement)) {
    const definition = unwrapped(statement.expression)
    return !ts.isClassExpression(definition) && forwards(definition)
  }
  if (!ts.isVariableStatement(statement)) {
    return false
  }
  return statement.declarationList.declarations
    .map(({ initializer }) => unwrapped(initializer))
    .filter(definesCode)
    .every((definition) => !ts.isClassExpression(definition) && forwards(definition))
}

/**
 * `logic` when the file has a top-level function or class, a `const` initialized by one, or a
 * statement that runs; `declarations` otherwise. A `const` initialized by a call is declarations
 * whatever the call does: the rule is about syntax.
 *
 * `forwarding` is a file whose only logic is functions that each make one call with their own
 * parameters and literals, such as a module's published names for its repository's reads.
 */
function classOf(text, fileName) {
  const logic = parse(text, fileName).statements.filter(isLogic)
  if (logic.length === 0) {
    return 'declarations'
  }
  const isConstant = (statement) =>
    !ts.isVariableStatement(statement) ||
    (statement.declarationList.flags & ts.NodeFlags.Const) !== 0
  return logic.every((statement) => isConstant(statement) && onlyForwards(statement))
    ? 'forwarding'
    : 'logic'
}

/** The functions and classes a statement defines: each `name`, and whether it is exported there. */
function definitions(statement) {
  const exported = (ts.getCombinedModifierFlags(statement) & ts.ModifierFlags.Export) !== 0
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations
      .filter(({ initializer }) => definesCode(initializer))
      .map(({ name }) => ({ name: name.getText(), exported }))
  }
  if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
    return [{ name: statement.name?.text ?? 'default', exported }]
  }
  return ts.isExportAssignment(statement) ? [{ name: 'default', exported: true }] : []
}

/** The names an export list, `export * as a` or `export default a` gives, by the local name. */
function listedExports(statement) {
  if (ts.isExportAssignment(statement) && ts.isIdentifier(statement.expression)) {
    return [[statement.expression.text, 'default']]
  }
  const clause = ts.isExportDeclaration(statement) ? statement.exportClause : undefined
  if (!clause || statement.isTypeOnly) {
    return []
  }
  if (ts.isNamespaceExport(clause)) {
    return [[clause.name.text, clause.name.text]]
  }
  return clause.elements
    .filter((element) => !element.isTypeOnly)
    .map(({ name, propertyName }) => [(propertyName ?? name).text, name.text])
}

/**
 * The names a file exports at run time that may be code: each function or class it defines and
 * exports, by any form, and each name it exports from elsewhere. A star export is `*`.
 */
function exportedCode(text, fileName) {
  const { statements } = parse(text, fileName)
  const defined = statements.filter(isLogic).flatMap(definitions)
  const local = new Set(defined.map(({ name }) => name))
  const constants = new Set(
    statements
      .filter((statement) => ts.isVariableStatement(statement) || ts.isEnumDeclaration(statement))
      .flatMap((statement) =>
        ts.isEnumDeclaration(statement)
          ? [statement.name.text]
          : statement.declarationList.declarations.map(({ name }) => name.getText()),
      )
      .filter((name) => !local.has(name)),
  )
  const listed = statements.flatMap((statement) => {
    if (ts.isExportDeclaration(statement) && !statement.isTypeOnly && !statement.exportClause) {
      return ['*']
    }
    const elsewhere = ts.isExportDeclaration(statement) && statement.moduleSpecifier !== undefined
    return listedExports(statement)
      .filter(([name]) => elsewhere || !constants.has(name))
      .map(([, exportedAs]) => exportedAs)
  })
  return [...defined.filter(({ exported }) => exported).map(({ name }) => name), ...listed]
}

module.exports = { classOf, exportedCode, parse }
