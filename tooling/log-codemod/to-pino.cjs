'use strict'

// Rewrites a source file's calls on a passed-down logger into calls on the process's logger (see
// the log-through-pino design, D10):
//
//   log.write('scan_failed', { error })        ->  log.warn({ event: 'scan_failed', error })
//   failureRun(log, { failed, recovered })     ->  failureRun(undefined, { failed, recovered })
//
// Each event's level comes from the catalogue. A logger parameter stays in its signature; one the
// rewrite leaves unused, or that hides the imported `log`, is renamed with a leading underscore.
// Anything else is left for a person and named. Temporary: the change's last PR deletes it.
//
// Usage: node tooling/log-codemod/to-pino.cjs <file>...

const { readFileSync, writeFileSync } = require('node:fs')
const { resolve } = require('node:path')
const ts = require('typescript')

const CATALOGUE = resolve(__dirname, '../../intake-server/src/events/catalogue.ts')
const LOG_MODULE = '#/events/log.ts'
const FAILURE_RUN_HELPERS = new Set(['failureRun', 'keyedFailureRun'])
/** A receiver that reads as a logger, for naming a `write` whose event is not a literal. */
const LOGGER_NAME = /log$/i

/** Each event's level, read from the catalogue's source. */
function catalogueLevels(text) {
  const source = ts.createSourceFile('catalogue.ts', text, ts.ScriptTarget.ES2023, true)
  const levels = new Map()

  const visit = (node) => {
    const isCatalogue =
      ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'CATALOGUE'
    if (!isCatalogue) {
      ts.forEachChild(node, visit)
      return
    }
    let literal = node.initializer
    while (literal && !ts.isObjectLiteralExpression(literal)) {
      literal = literal.expression
    }
    for (const property of literal?.properties ?? []) {
      const level = levelOf(property)
      if (level) {
        levels.set(property.name.text, level)
      }
    }
  }

  visit(source)
  return levels
}

function levelOf(property) {
  if (!ts.isPropertyAssignment(property) || !ts.isObjectLiteralExpression(property.initializer)) {
    return undefined
  }
  const level = property.initializer.properties.find(
    (member) => ts.isPropertyAssignment(member) && member.name.getText() === 'level',
  )
  return level && ts.isStringLiteral(level.initializer) ? level.initializer.text : undefined
}

/** One file checked on its own, which is enough to tell which declaration a name refers to. */
function analysed(fileName, text) {
  const options = { noResolve: true, noLib: true, target: ts.ScriptTarget.ES2023 }
  const host = {
    getSourceFile: (name) =>
      name === fileName ? ts.createSourceFile(name, text, ts.ScriptTarget.ES2023, true) : undefined,
    getDefaultLibFileName: () => 'lib.d.ts',
    writeFile: () => undefined,
    getCurrentDirectory: () => '/',
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: (name) => name === fileName,
    readFile: (name) => (name === fileName ? text : undefined),
  }
  const program = ts.createProgram([fileName], options, host)
  return { source: program.getSourceFile(fileName), checker: program.getTypeChecker() }
}

function lineOf(source, node) {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
}

/** The `write` call's record object: the event first, then the fields it was given. */
function recordText(source, event, fields) {
  if (!fields) {
    return `{ event: '${event}' }`
  }
  if (!ts.isObjectLiteralExpression(fields)) {
    return `{ event: '${event}', ...${fields.getText(source)} }`
  }
  const inner = source.text.slice(fields.getStart(source) + 1, fields.getEnd() - 1).trim()
  return inner.length === 0 ? `{ event: '${event}' }` : `{ event: '${event}', ${inner} }`
}

/**
 * How the call names its level: `.warn` for a fixed one, or an index for a per-call override whose
 * value is only known when it runs. Undefined for options the rewrite does not know.
 */
function levelAccess(source, options, cataloguedLevel, fields) {
  if (!options) {
    return `.${cataloguedLevel}`
  }
  const single = ts.isObjectLiteralExpression(options) && options.properties.length === 1
  const property = single ? options.properties[0] : undefined
  if (!property || property.name?.getText(source) !== 'level') {
    return undefined
  }
  if (ts.isPropertyAssignment(property) && ts.isStringLiteral(property.initializer)) {
    return `.${property.initializer.text}`
  }
  // A level read when the call runs is now read before the fields are built, so neither may do
  // work of its own: building the fields could have changed the level.
  if (fields && hasEffects(fields)) {
    return undefined
  }
  if (ts.isShorthandPropertyAssignment(property)) {
    return `[level ?? '${cataloguedLevel}']`
  }
  if (!ts.isPropertyAssignment(property) || hasEffects(property.initializer)) {
    return undefined
  }
  const given = property.initializer.getText(source)
  const simple =
    ts.isIdentifier(property.initializer) || ts.isPropertyAccessExpression(property.initializer)
  return `[${simple ? given : `(${given})`} ?? '${cataloguedLevel}']`
}

/** Whether evaluating the expression can do more than read: a call, an await or an assignment. */
function hasEffects(expression) {
  let found = false
  const visit = (node) => {
    const assigns =
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    found ||=
      assigns ||
      ts.isCallExpression(node) ||
      ts.isNewExpression(node) ||
      ts.isAwaitExpression(node) ||
      ts.isYieldExpression(node) ||
      ts.isTaggedTemplateExpression(node) ||
      ts.isPrefixUnaryExpression(node) ||
      ts.isPostfixUnaryExpression(node)
    ts.forEachChild(node, visit)
  }
  visit(expression)
  return found
}

function isLocalBinding(symbol) {
  const declaration = symbol?.declarations?.[0]
  return (
    declaration !== undefined &&
    (ts.isParameter(declaration) ||
      ts.isVariableDeclaration(declaration) ||
      ts.isBindingElement(declaration))
  )
}

function isSignatureBinding(declaration) {
  if (ts.isParameter(declaration)) {
    return declaration.modifiers === undefined
  }
  let node = declaration
  while (ts.isBindingElement(node)) {
    node = node.parent.parent
  }
  return ts.isParameter(node)
}

/** The node whose scope declares `symbol`. */
function scopeOf(symbol) {
  let node = symbol.declarations[0].parent
  while (node.parent && node.locals?.get(symbol.name) !== symbol) {
    node = node.parent
  }
  return node
}

/** Whether one scope is the other or lies inside it. */
function nested(first, second) {
  const within = (inner, outer) => {
    for (let node = inner; node; node = node.parent) {
      if (node === outer) {
        return true
      }
    }
    return false
  }
  return within(first, second) || within(second, first)
}

/** A name or a property of one: reading it does nothing, so the rewrite may drop it. */
function isPlainReference(expression) {
  let node = expression
  while (ts.isPropertyAccessExpression(node) || ts.isNonNullExpression(node)) {
    node = node.expression
  }
  return ts.isIdentifier(node) || node.kind === ts.SyntaxKind.ThisKeyword
}

/** Every identifier's text in the file, for choosing a new name that is not taken. */
function identifierNames(source) {
  const names = new Set()
  const visit = (node) => {
    if (ts.isIdentifier(node)) {
      names.add(node.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return names
}

function containsChildCall(receiver) {
  let found = false

  const visit = (node) => {
    const isChild =
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'child'
    found ||= isChild
    ts.forEachChild(node, visit)
  }

  visit(receiver)
  return found
}

/** The declaration an identifier used as a value refers to, through a shorthand property too. */
function valueSymbol(checker, identifier) {
  if (ts.isShorthandPropertyAssignment(identifier.parent)) {
    return checker.getShorthandAssignmentValueSymbol(identifier.parent)
  }
  return checker.getSymbolAtLocation(identifier)
}

/** Every use of `symbol` outside its own declaration. */
function referencesTo(source, checker, symbol) {
  const references = []

  const visit = (node) => {
    const isDeclarationName = symbol.declarations.some((declaration) => declaration.name === node)
    if (ts.isIdentifier(node) && !isDeclarationName && valueSymbol(checker, node) === symbol) {
      references.push(node)
    }
    ts.forEachChild(node, visit)
  }

  visit(source)
  return references
}

function importEdit(source) {
  const imports = source.statements.filter(ts.isImportDeclaration)
  const fromLog = imports.find((statement) => statement.moduleSpecifier.text === LOG_MODULE)
  const named = fromLog?.importClause?.namedBindings
  if (named && ts.isNamedImports(named) && !fromLog.importClause.isTypeOnly) {
    if (named.elements.some((element) => element.name.text === 'log')) {
      return undefined
    }
    return {
      start: named.elements[0].getStart(source),
      end: named.elements[0].getStart(source),
      text: 'log, ',
    }
  }
  const last = imports.at(-1)
  const at = last ? last.getEnd() : 0
  const line = `import { log } from '${LOG_MODULE}'`
  return { start: at, end: at, text: last ? `\n${line}` : `${line}\n` }
}

/**
 * The file's text with its logger calls rewritten, how many were, and what is left for a person.
 * `levels` maps each event to its catalogued level.
 */
function convert(fileName, text, levels) {
  const { source, checker } = analysed(fileName, text)
  const edits = []
  const manual = []
  /** Identifiers the rewrite removes: a call's receiver, or a helper's logger argument. */
  const consumed = new Set()
  const hidingLog = new Set()
  const receivers = new Set()
  let converted = 0
  /** Whether an edit writes a reference to the imported `log`. */
  let writesLog = false
  const taken = identifierNames(source)

  const noteReceiver = (expression) => {
    if (ts.isIdentifier(expression)) {
      consumed.add(expression)
      const symbol = checker.getSymbolAtLocation(expression)
      if (isLocalBinding(symbol)) {
        receivers.add(symbol)
      }
    }
  }

  /** Every enclosing scope's own `log`, innermost first: renaming one can uncover the next. */
  const noteHiddenLog = (node) => {
    for (let scope = node.parent; scope; scope = scope.parent) {
      const local = scope.locals?.get('log')
      if (isLocalBinding(local)) {
        hidingLog.add(local)
      }
    }
  }

  const convertWrite = (call) => {
    const receiver = call.expression.expression
    const [eventNode, fields, options] = call.arguments
    const event = eventNode.text
    const access = levelAccess(source, options, levels.get(event), fields)
    if (containsChildCall(receiver)) {
      manual.push(`${lineOf(source, call)}: a child logger; give its fields through a context`)
      return
    }
    if (ts.isOptionalChain(call)) {
      manual.push(
        `${lineOf(source, call)}: a logger that may be absent; decide what its absence meant`,
      )
      return
    }
    if (!isPlainReference(receiver)) {
      manual.push(
        `${lineOf(source, call)}: a logger built where it is used; keep what building it does`,
      )
      return
    }
    if (!access || call.arguments.length > 3) {
      manual.push(`${lineOf(source, call)}: options the rewrite does not know`)
      return
    }
    noteReceiver(receiver)
    noteHiddenLog(call)
    edits.push({
      start: call.getStart(source),
      end: call.getEnd(),
      text: `log${access}(${recordText(source, event, fields)})`,
    })
    converted += 1
    writesLog = true
  }

  const convertHelper = (call) => {
    const [logger] = call.arguments
    const isUndefined = ts.isIdentifier(logger) && logger.text === 'undefined'
    if (isUndefined) {
      return
    }
    if (!isPlainReference(logger)) {
      manual.push(`${lineOf(source, call)}: a logger chosen where it is passed; pass undefined`)
      return
    }
    noteReceiver(logger)
    edits.push({ start: logger.getStart(source), end: logger.getEnd(), text: 'undefined' })
    converted += 1
  }

  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const first = node.arguments[0]
      const isWrite =
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === 'write' &&
        first !== undefined &&
        ts.isStringLiteral(first) &&
        levels.has(first.text)
      const isHelper =
        ts.isIdentifier(callee) && FAILURE_RUN_HELPERS.has(callee.text) && first !== undefined
      const isDynamicWrite =
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === 'write' &&
        first !== undefined &&
        !ts.isStringLiteral(first) &&
        LOGGER_NAME.test(callee.expression.getText(source))
      if (isWrite) {
        convertWrite(node)
      } else if (isHelper) {
        convertHelper(node)
      } else if (isDynamicWrite) {
        manual.push(`${lineOf(source, node)}: an event chosen when the call runs`)
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(source)
  if (converted === 0) {
    return { text, converted, manual }
  }

  /** Each new name with the scope it was given in; nested scopes may not share one. */
  const renames = []
  for (const symbol of new Set([...receivers, ...hidingLog])) {
    const declaration = symbol.declarations[0]
    const remaining = referencesTo(source, checker, symbol).filter((node) => !consumed.has(node))
    const unused = remaining.length === 0
    if (!unused && !hidingLog.has(symbol)) {
      continue
    }
    if (unused && !isSignatureBinding(declaration)) {
      manual.push(`${lineOf(source, declaration)}: \`${symbol.name}\` is no longer used; remove it`)
      // Left under its own name, a local `log` would take the converted calls from the import.
      if (!hidingLog.has(symbol)) {
        continue
      }
    }
    const scope = scopeOf(symbol)
    const clashes = (candidate) =>
      taken.has(candidate) ||
      renames.some((other) => other.name === candidate && nested(other.scope, scope))
    let renamed = `_${symbol.name}`
    for (let count = 2; clashes(renamed); count += 1) {
      renamed = `_${symbol.name}${count}`
    }
    renames.push({ name: renamed, scope })
    const name = declaration.name
    const shorthandBinding =
      ts.isBindingElement(declaration) &&
      ts.isObjectBindingPattern(declaration.parent) &&
      !declaration.propertyName
    edits.push({
      start: name.getStart(source),
      end: name.getEnd(),
      text: shorthandBinding ? `${symbol.name}: ${renamed}` : renamed,
    })
    for (const reference of remaining) {
      const shorthand = ts.isShorthandPropertyAssignment(reference.parent)
      edits.push({
        start: reference.getStart(source),
        end: reference.getEnd(),
        text: shorthand ? `${symbol.name}: ${renamed}` : renamed,
      })
    }
  }

  const moduleLog = checker
    .getSymbolsInScope(source, ts.SymbolFlags.Value)
    .find((symbol) => symbol.name === 'log')
  if (isLocalBinding(moduleLog) && !hidingLog.has(moduleLog)) {
    manual.push(`${lineOf(source, moduleLog.declarations[0])}: a module-level \`log\`; remove it`)
  }
  const added = writesLog ? importEdit(source) : undefined
  if (added) {
    edits.push(added)
  }

  edits.sort((a, b) => b.start - a.start)
  let result = text
  let lowest = Number.POSITIVE_INFINITY
  for (const edit of edits) {
    if (edit.end > lowest) {
      const line = source.getLineAndCharacterOfPosition(edit.start).line + 1
      manual.push(`${line}: a call inside another call`)
      continue
    }
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end)
    lowest = edit.start
  }
  return { text: result, converted, manual }
}

function main(files) {
  if (files.length === 0) {
    process.stderr.write('usage: to-pino.cjs <file>...\n')
    process.exitCode = 2
    return
  }
  const levels = catalogueLevels(readFileSync(CATALOGUE, 'utf8'))
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    const result = convert(resolve(file), text, levels)
    if (result.text !== text) {
      writeFileSync(file, result.text)
    }
    process.stdout.write(`${file}: ${result.converted} converted\n`)
    for (const note of result.manual) {
      process.stdout.write(`  by hand, line ${note}\n`)
    }
  }
}

if (require.main === module) {
  main(process.argv.slice(2))
}

module.exports = { catalogueLevels, convert }
