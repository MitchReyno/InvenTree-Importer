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

/** Whether an expression is itself a function or a class, under parentheses and type wrappers. */
function definesCode(expression) {
  let inner = expression
  while (inner && WRAPPERS.has(inner.kind)) {
    inner = inner.expression
  }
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

/**
 * `logic` when the file has a top-level function or class, a `const` initialized by one, or a
 * statement that runs; `declarations` otherwise. A `const` initialized by a call is declarations
 * whatever the call does: the rule is about syntax.
 */
function classOf(text, fileName) {
  return parse(text, fileName).statements.some(isLogic) ? 'logic' : 'declarations'
}

module.exports = { classOf, parse }
