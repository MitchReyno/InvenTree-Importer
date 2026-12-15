'use strict'

// Table ownership check for the intake server's PostgreSQL data layer. It reads
// `intake-server/table-ownership.json`, the migrations and every non-test file in
// `intake-server/src`, and reports statements and imports that break the ownership rules in
// `intake-server/CODE_GUIDELINES.md` ("Services and repositories").
//
// A best-effort static scan, not a proof. It does not see:
// - tests and `intake-server/scripts`, which may name any table;
// - a table name held in a variable, passed to `sql.identifier`, or assembled at run time;
// - the relations a spliced fragment brings into its consumer (fragments are classified where
//   they are written, and their edges are listed);
// - access made by triggers;
// - table-free effects such as advisory locks and transaction control.
// Reviewers check these gaps.

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

const MAP_FILE = 'table-ownership.json'
const MIGRATION_FILE = /^\d{4}_[a-z_]+\.sql$/
const DATABASE_FILE = 'src/db/database.ts'
const AUTHORITY_FILE = 'src/db/authority.ts'
const DYNAMIC_IMPORT = 'import()'
const DATABASE_SCHEMA = 'src/db/schema.ts'
const SHARED_MODULE = 'db'
// The migration runner creates its own ledger; SQLite stores elsewhere are out of scope.
const RUNNER_MODULE = 'operations'
const ROOT_MODULE = '(root)'
const PLACEHOLDER = '\u0000'
const NAME = '[a-z_][a-z0-9_]*'
// TODO(#818): a relation in a schema other than public is read as a table named for the schema.
const RELATION = `(?:ONLY\\s+)?(?:public\\.)?"?(${NAME})"?`
const WRITE_KEYWORDS = new Set([
  'DELETE FROM',
  'INSERT INTO',
  'LOCK TABLE',
  'UPDATE',
  'TABLE',
  'TABLE IF NOT EXISTS',
])
const LIST_KEYWORDS = new Set(['FROM', 'USING', 'LOCK TABLE'])
const NOT_ALIAS =
  '(?!(?:WHERE|JOIN|LEFT|RIGHT|INNER|FULL|CROSS|NATURAL|LATERAL|ON|GROUP|ORDER|LIMIT|OFFSET|FOR|SET|USING|RETURNING|WINDOW|HAVING|UNION|EXCEPT|INTERSECT|AND|OR|IN|SHARE|NOWAIT|WITH)\\b)'
const LOCK_CLAUSE = new RegExp(
  `\\bFOR\\s+(?:NO\\s+KEY\\s+UPDATE|UPDATE|KEY\\s+SHARE|SHARE)\\b(?:\\s+OF\\s+${NAME}(?:\\s*,\\s*${NAME})*)?(?:\\s+(?:NOWAIT|SKIP\\s+LOCKED))?`,
  'g',
)
const RULE_EXEMPT =
  /^(?:GRANT|REVOKE|COMMENT\s+ON|ALTER\s+DEFAULT\s+PRIVILEGES)\b|^ALTER\b[\s\S]*\bOWNER\s+TO\b/
const COMMAND_LINE_ARGUMENT = /^--[a-z][a-z0-9-]*(?:=|$)/
const CATALOGUE_CALL =
  /\b(?:to_regclass|to_regtype|has_table_privilege|has_any_column_privilege|has_column_privilege|has_schema_privilege|has_sequence_privilege|pg_relation_size|pg_total_relation_size|pg_table_size|pg_indexes_size|pg_get_serial_sequence)\s*\(/g
// Drizzle query builder methods: a table constant passed to one stays part of the same statement.
const BUILDER_METHODS = new Set([
  '$dynamic',
  '$with',
  'append',
  'as',
  'crossJoin',
  'delete',
  'except',
  'exceptAll',
  'for',
  'from',
  'fullJoin',
  'getSQL',
  'groupBy',
  'having',
  'innerJoin',
  'innerJoinLateral',
  'insert',
  'intersect',
  'intersectAll',
  'leftJoin',
  'leftJoinLateral',
  'limit',
  'offset',
  'onConflictDoNothing',
  'onConflictDoUpdate',
  'orderBy',
  'returning',
  'rightJoin',
  'select',
  'selectDistinct',
  'selectDistinctOn',
  'set',
  'union',
  'unionAll',
  'update',
  'values',
  'where',
  'with',
])

function hash(text) {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 16)
}

function sortedUnique(values) {
  return [...new Set(values)].sort()
}

function sameList(left, right) {
  const a = sortedUnique(left ?? [])
  const b = sortedUnique(right ?? [])
  return a.length === b.length && a.every((value, index) => value === b[index])
}

// ---------------------------------------------------------------------------------------------
// SQL text

/** Blanks comments, keeping offsets, so prose in a comment is never read as SQL. */
function blankComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
    .replace(/--[^\n]*/g, (comment) =>
      COMMAND_LINE_ARGUMENT.test(comment) ? comment : ' '.repeat(comment.length),
    )
}

/** Blanks quoted names inside catalogue calls such as `to_regclass('public.x')`: they read no data. */
function blankCatalogueArguments(text) {
  let out = text
  for (const match of text.matchAll(CATALOGUE_CALL)) {
    const open = match.index + match[0].length
    let depth = 1
    let index = open
    while (index < text.length && depth > 0) {
      if (text[index] === '(') depth += 1
      else if (text[index] === ')') depth -= 1
      index += 1
    }
    const inner = out.slice(open, index).replace(/'[^']*'/g, (quoted) => ' '.repeat(quoted.length))
    out = out.slice(0, open) + inner + out.slice(index)
  }
  return out
}

/** Splits SQL text into commands at top-level semicolons, outside quotes, comments and dollar quotes. */
function splitCommands(text) {
  const commands = []
  let depth = 0
  let start = 0
  let index = 0
  while (index < text.length) {
    const char = text[index]
    if (char === "'" || char === '"') {
      const end = text.indexOf(char, index + 1)
      index = end < 0 ? text.length : end + 1
      continue
    }
    if (char === '-' && text[index + 1] === '-') {
      const end = text.indexOf('\n', index)
      index = end < 0 ? text.length : end + 1
      continue
    }
    if (char === '/' && text[index + 1] === '*') {
      const end = text.indexOf('*/', index + 2)
      index = end < 0 ? text.length : end + 2
      continue
    }
    if (char === '$') {
      const tag = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(text.slice(index))
      if (tag) {
        const end = text.indexOf(tag[0], index + tag[0].length)
        index = end < 0 ? text.length : end + tag[0].length
        continue
      }
    }
    if (char === '(') depth += 1
    else if (char === ')') depth = Math.max(0, depth - 1)
    else if (char === ';' && depth === 0) {
      commands.push({ text: text.slice(start, index), offset: start })
      start = index + 1
    }
    index += 1
  }
  commands.push({ text: text.slice(start), offset: start })
  return commands.filter((command) => command.text.trim() !== '')
}

function leadingSql(text) {
  return blankComments(text).trimStart()
}

/**
 * The relations a piece of SQL reads and writes, the stored functions it calls and its row locks.
 * Application SQL is matched on uppercase keywords; migration function bodies with `anyCase`.
 */
function sqlAccess(text, relations, functions, { anyCase = false } = {}) {
  const flags = anyCase ? 'gi' : 'g'
  const clean = blankComments(blankCatalogueArguments(text))
  const reads = new Set()
  const writes = new Set()
  const calls = new Set()
  const keyword = new RegExp(
    `\\b(DELETE\\s+FROM|INSERT\\s+INTO|LOCK\\s+TABLE|TABLE\\s+IF\\s+NOT\\s+EXISTS|FROM|JOIN|INTO|UPDATE|TABLE|USING)\\s+${RELATION}`,
    flags,
  )
  const next = new RegExp(
    `^(?:\\s+(?:AS\\s+)?${NOT_ALIAS}${NAME})?\\s*,\\s*${RELATION}`,
    anyCase ? 'i' : '',
  )
  const note = (word, name) => {
    const relation = name.toLowerCase()
    if (!relations.has(relation)) return
    if (WRITE_KEYWORDS.has(word)) writes.add(relation)
    else reads.add(relation)
  }
  for (const match of clean.matchAll(keyword)) {
    const word = match[1].toUpperCase().replace(/\s+/g, ' ')
    note(word, match[2])
    if (!LIST_KEYWORDS.has(word)) continue
    let rest = clean.slice(match.index + match[0].length)
    for (let more = next.exec(rest); more; more = next.exec(rest)) {
      note(word, more[1])
      rest = rest.slice(more[0].length)
    }
  }
  for (const match of clean.matchAll(new RegExp(`\\bpublic\\."?(${NAME})"?`, flags))) {
    const relation = match[1].toLowerCase()
    if (relations.has(relation) && !writes.has(relation)) reads.add(relation)
  }
  for (const match of clean.matchAll(new RegExp(`\\b(?:public\\.)?(${NAME})\\s*\\(`, flags))) {
    const name = match[1].toLowerCase()
    if (functions.has(name)) calls.add(name)
  }
  for (const relation of writes) reads.delete(relation)
  const locks = anyCase
    ? []
    : [...clean.matchAll(LOCK_CLAUSE)].map((match) => match[0].replace(/\s+/g, ' '))
  return { reads, writes, calls, locks }
}

// ---------------------------------------------------------------------------------------------
// Migrations

function dollarBody(sql, from) {
  const as = /\bAS\s+(\$[A-Za-z_]*\$)/gi
  as.lastIndex = from
  const match = as.exec(sql)
  if (!match) return { body: '', end: from }
  const start = match.index + match[0].length
  const end = sql.indexOf(match[1], start)
  return {
    body: sql.slice(start, end < 0 ? sql.length : end),
    end: end < 0 ? sql.length : end + match[1].length,
  }
}

/** Relations and stored functions the migrations leave in place, in the order they apply. */
function migrationCatalogue(migrations) {
  const relations = new Map()
  const functions = new Map()
  for (const [name, text] of [...migrations].sort(([a], [b]) => a.localeCompare(b))) {
    const sql = blankComments(text)
    const events = []
    const collect = (regex, kind) => {
      for (const match of sql.matchAll(regex)) events.push({ index: match.index, kind, match })
    }
    collect(
      new RegExp(
        `CREATE\\s+(?:UNLOGGED\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(?:public\\.)?"?(${NAME})"?`,
        'gi',
      ),
      'table',
    )
    collect(
      new RegExp(
        `CREATE\\s+(?:OR\\s+REPLACE\\s+)?(?:MATERIALIZED\\s+)?VIEW\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(?:public\\.)?"?(${NAME})"?`,
        'gi',
      ),
      'view',
    )
    collect(
      new RegExp(
        `DROP\\s+(?:TABLE|VIEW|MATERIALIZED\\s+VIEW)\\s+(?:IF\\s+EXISTS\\s+)?((?:(?:public\\.)?"?${NAME}"?\\s*,?\\s*)+)`,
        'gi',
      ),
      'drop',
    )
    collect(
      new RegExp(
        `ALTER\\s+(?:TABLE|VIEW)\\s+(?:IF\\s+EXISTS\\s+)?(?:public\\.)?"?(${NAME})"?\\s+RENAME\\s+TO\\s+"?(${NAME})"?`,
        'gi',
      ),
      'rename',
    )
    collect(
      new RegExp(
        `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:public\\.)?"?(${NAME})"?\\s*\\(`,
        'gi',
      ),
      'function',
    )
    collect(
      new RegExp(`DROP\\s+FUNCTION\\s+(?:IF\\s+EXISTS\\s+)?(?:public\\.)?"?(${NAME})"?`, 'gi'),
      'drop-function',
    )
    events.sort((a, b) => a.index - b.index)
    for (const { kind, match } of events) {
      const first = match[1].toLowerCase()
      if (kind === 'table' || kind === 'view') relations.set(first, { kind, migration: name })
      else if (kind === 'drop') {
        for (const dropped of match[1].split(','))
          relations.delete(
            dropped
              .trim()
              .replace(/^public\./, '')
              .replace(/"/g, '')
              .toLowerCase(),
          )
      } else if (kind === 'rename' && relations.has(first)) {
        relations.set(match[2].toLowerCase(), relations.get(first))
        relations.delete(first)
      } else if (kind === 'function') {
        functions.set(first, { migration: name, body: dollarBody(text, match.index).body })
      } else if (kind === 'drop-function') functions.delete(first)
    }
  }
  return { relations, functions }
}

/** Each stored function's reads and writes, through the functions it calls. */
function functionAccess(functions, relations) {
  const names = new Set(functions.keys())
  const direct = new Map()
  for (const [name, { body }] of functions)
    direct.set(name, sqlAccess(body, relations, names, { anyCase: true }))
  const resolved = new Map()
  for (const name of functions.keys()) {
    const reads = new Set()
    const writes = new Set()
    const seen = new Set()
    const visit = (current) => {
      if (seen.has(current)) return
      seen.add(current)
      const access = direct.get(current)
      access.reads.forEach((relation) => reads.add(relation))
      access.writes.forEach((relation) => writes.add(relation))
      access.calls.forEach(visit)
    }
    visit(name)
    writes.forEach((relation) => reads.delete(relation))
    resolved.set(name, {
      migration: functions.get(name).migration,
      reads: sortedUnique(reads),
      writes: sortedUnique(writes),
    })
  }
  return resolved
}

// ---------------------------------------------------------------------------------------------
// Source files

function moduleOf(file, subAreas) {
  const parts = file.split('/')
  if (parts.length <= 2) return ROOT_MODULE
  let module = parts[1]
  for (let depth = 2; depth < parts.length - 1; depth += 1) {
    const candidate = parts.slice(1, depth + 1).join('/')
    if (subAreas.has(candidate)) module = candidate
  }
  return module
}

function isRepository(file) {
  const base = path.posix.basename(file)
  return base.endsWith('.repository.ts') && base !== 'repository.ts'
}

function isSchema(file) {
  return path.posix.basename(file) === 'schema.ts'
}

function resolveSpecifier(from, specifier) {
  if (specifier.startsWith('#/')) return `src/${specifier.slice(2)}`
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    return path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier))
  }
  return null
}

function isFunctionLike(node) {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  )
}

function bindsName(binding, name) {
  if (ts.isIdentifier(binding)) return binding.text === name
  if (ts.isObjectBindingPattern(binding) || ts.isArrayBindingPattern(binding)) {
    return binding.elements.some(
      (element) => !ts.isOmittedExpression(element) && bindsName(element.name, name),
    )
  }
  return false
}

function inTypePosition(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isTypeNode(current) || ts.isHeritageClause(current)) return true
    if (ts.isStatement(current) || isFunctionLike(current) || ts.isSourceFile(current)) return false
  }
  return false
}

/** Whether an identifier is a reference to a value, not a declaration or a property name. */
function isValueReference(node) {
  const parent = node.parent
  if (!parent) return false
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false
  if (ts.isQualifiedName(parent)) return false
  if (ts.isPropertyAssignment(parent) && parent.name === node) return false
  if (ts.isBindingElement(parent) && (parent.name === node || parent.propertyName === node))
    return false
  if (
    (ts.isVariableDeclaration(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isParameter(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isInterfaceDeclaration(parent) ||
      ts.isTypeAliasDeclaration(parent) ||
      ts.isEnumMember(parent) ||
      ts.isEnumDeclaration(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent)) &&
    parent.name === node
  ) {
    return false
  }
  if (
    ts.isImportSpecifier(parent) ||
    ts.isImportClause(parent) ||
    ts.isNamespaceImport(parent) ||
    ts.isExportSpecifier(parent) ||
    ts.isLabeledStatement(parent) ||
    ts.isBreakOrContinueStatement(parent)
  ) {
    return false
  }
  return !inTypePosition(node)
}

function literalText(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    return { text: node.text, spans: [] }
  let text = node.head.text
  const spans = []
  for (const span of node.templateSpans) {
    spans.push({ index: text.length, expression: span.expression })
    text += PLACEHOLDER + span.literal.text
  }
  return { text, spans }
}

function isSqlLiteral(node) {
  if (!(
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateExpression(node)
  ))
    return false
  const parent = node.parent
  if (!parent) return false
  if (
    ts.isImportDeclaration(parent) ||
    ts.isExportDeclaration(parent) ||
    ts.isExternalModuleReference(parent)
  )
    return false
  if (ts.isLiteralTypeNode(parent) || ts.isImportTypeNode(parent)) return false
  if (
    (ts.isPropertyAssignment(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isMethodDeclaration(parent)) &&
    parent.name === node
  )
    return false
  if (ts.isCallExpression(parent) && parent.expression.kind === ts.SyntaxKind.ImportKeyword)
    return false
  if (
    ts.isCallExpression(parent) &&
    ts.isIdentifier(parent.expression) &&
    parent.expression.text === 'require'
  )
    return false
  return !inTypePosition(node)
}

function normalise(text) {
  return text.replace(/\s+/g, ' ').trim()
}

function lineOf(source, position) {
  return source.getLineAndCharacterOfPosition(position).line + 1
}

/** Parses one source file: imports, top-level declarations and exports. */
function parseFile(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const imports = []
  const bindings = new Map()
  const declarations = new Map()
  const exports = new Map()
  const reexports = []
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const specifier = statement.moduleSpecifier.text
      const resolved = resolveSpecifier(file, specifier)
      const clause = statement.importClause
      const record = {
        specifier,
        resolved,
        line: lineOf(source, statement.getStart()),
        typeOnly: Boolean(clause?.isTypeOnly),
        named: [],
        namespace: null,
      }
      if (clause?.name) {
        record.named.push({
          imported: 'default',
          local: clause.name.text,
          typeOnly: record.typeOnly,
        })
      }
      if (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
        record.namespace = clause.namedBindings.name.text
      } else if (clause?.namedBindings) {
        for (const element of clause.namedBindings.elements) {
          record.named.push({
            imported: (element.propertyName ?? element.name).text,
            local: element.name.text,
            typeOnly: record.typeOnly || element.isTypeOnly,
          })
        }
      }
      imports.push(record)
      for (const named of record.named)
        bindings.set(named.local, {
          specifier,
          resolved,
          imported: named.imported,
          typeOnly: named.typeOnly,
        })
      if (record.namespace)
        bindings.set(record.namespace, {
          specifier,
          resolved,
          imported: '*',
          typeOnly: record.typeOnly,
        })
    } else if (ts.isExportDeclaration(statement)) {
      const resolved =
        statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
          ? resolveSpecifier(file, statement.moduleSpecifier.text)
          : null
      if (statement.moduleSpecifier) {
        const record = {
          specifier: statement.moduleSpecifier.text,
          resolved,
          line: lineOf(source, statement.getStart()),
          typeOnly: statement.isTypeOnly,
          named: [],
          namespace: null,
          reexport: true,
        }
        if (!statement.exportClause) record.namespace = '*'
        else if (ts.isNamedExports(statement.exportClause)) {
          for (const element of statement.exportClause.elements) {
            record.named.push({
              imported: (element.propertyName ?? element.name).text,
              local: element.name.text,
              typeOnly: statement.isTypeOnly || element.isTypeOnly,
            })
          }
        }
        imports.push(record)
        reexports.push(record)
      } else if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements)
          exports.set(element.name.text, (element.propertyName ?? element.name).text)
      }
    } else if (ts.isFunctionDeclaration(statement) && statement.name) {
      declarations.set(statement.name.text, statement)
      if (statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword))
        exports.set(statement.name.text, statement.name.text)
    } else if (ts.isVariableStatement(statement)) {
      const exported = statement.modifiers?.some(
        (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
      )
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name)) continue
        declarations.set(declaration.name.text, declaration)
        if (exported) exports.set(declaration.name.text, declaration.name.text)
      }
    } else if (ts.isClassDeclaration(statement) && statement.name) {
      declarations.set(statement.name.text, statement)
    }
  }
  // A literal `import()` loads the whole module, so it counts as a namespace value import.
  const visitDynamic = (node) => {
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0 &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      const specifier = node.arguments[0].text
      imports.push({
        specifier,
        resolved: resolveSpecifier(file, specifier),
        line: lineOf(source, node.getStart()),
        typeOnly: false,
        named: [],
        namespace: DYNAMIC_IMPORT,
      })
    }
    ts.forEachChild(node, visitDynamic)
  }
  visitDynamic(source)
  return { file, text, source, imports, bindings, declarations, exports, reexports }
}

/** Where a name a file imports is declared: a top-level declaration in a source file. */
function resolveExport(files, file, name, seen = new Set()) {
  const key = `${file}#${name}`
  if (seen.has(key)) return null
  seen.add(key)
  const parsed = files.get(file)
  if (!parsed) return null
  if (parsed.exports.has(name)) {
    const local = parsed.exports.get(name)
    if (parsed.declarations.has(local)) return { file, name: local }
    const binding = parsed.bindings.get(local)
    if (binding?.resolved) return resolveExport(files, binding.resolved, binding.imported, seen)
    return null
  }
  for (const record of parsed.reexports) {
    if (!record.resolved) continue
    if (record.namespace === '*') {
      const found = resolveExport(files, record.resolved, name, seen)
      if (found) return found
    }
    const named = record.named.find((entry) => entry.local === name)
    if (named) return resolveExport(files, record.resolved, named.imported, seen)
  }
  return null
}

/** Resolves an identifier to a parameter, a local variable, a top-level declaration or an import. */
function resolveIdentifier(parsed, identifier) {
  const name = identifier.text
  for (let node = identifier.parent; node; node = node.parent) {
    if (isFunctionLike(node)) {
      if (node.parameters.some((parameter) => bindsName(parameter.name, name)))
        return { kind: 'parameter' }
      if (ts.isFunctionExpression(node) && node.name?.text === name) return { kind: 'parameter' }
    }
    if (
      ts.isCatchClause(node) &&
      node.variableDeclaration &&
      bindsName(node.variableDeclaration.name, name)
    )
      return { kind: 'parameter' }
    if (
      (ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) &&
      node.initializer &&
      ts.isVariableDeclarationList(node.initializer)
    ) {
      if (node.initializer.declarations.some((declaration) => bindsName(declaration.name, name)))
        return { kind: 'parameter' }
    }
    if (ts.isSourceFile(node)) {
      if (parsed.declarations.has(name)) return { kind: 'top', file: parsed.file, name }
      const binding = parsed.bindings.get(name)
      if (binding) return { kind: 'import', binding }
      return { kind: 'global' }
    }
    if (
      ts.isBlock(node) ||
      ts.isModuleBlock(node) ||
      ts.isCaseClause(node) ||
      ts.isDefaultClause(node)
    ) {
      for (const statement of node.statements) {
        if (ts.isVariableStatement(statement)) {
          for (const declaration of statement.declarationList.declarations) {
            if (!bindsName(declaration.name, name)) continue
            if (ts.isIdentifier(declaration.name)) return { kind: 'local', declaration }
            return { kind: 'parameter' }
          }
        } else if (
          (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
          statement.name?.text === name
        ) {
          return { kind: 'local', declaration: statement }
        }
      }
    }
  }
  return { kind: 'global' }
}

/** Whether an expression awaits, outside nested functions: it runs a query rather than building SQL. */
function awaits(node) {
  let found = false
  const visit = (child) => {
    if (found || isFunctionLike(child)) return
    if (ts.isAwaitExpression(child)) found = true
    else ts.forEachChild(child, visit)
  }
  visit(node)
  return found
}

function contains(outer, inner) {
  return inner.pos >= outer.pos && inner.end <= outer.end && inner !== outer
}

function topLevelOf(parsed, node) {
  for (const [name, declaration] of parsed.declarations) {
    if (contains(declaration, node) || declaration === node) return { name, declaration }
  }
  return null
}

// ---------------------------------------------------------------------------------------------
// Statements

class Tree {
  constructor({ files, migrations, map }) {
    this.map = map
    this.migrations = migrations
    this.parsed = new Map()
    for (const [file, text] of files) this.parsed.set(file, parseFile(file, text))
    this.subAreas = new Set()
    for (const file of this.parsed.keys()) {
      if (!isSchema(file)) continue
      const dir = path.posix.dirname(file).split('/').slice(1).join('/')
      if (dir.includes('/')) this.subAreas.add(dir)
    }
    this.modules = new Set([...this.parsed.keys()].map((file) => moduleOf(file, this.subAreas)))
    this.catalogue = migrationCatalogue(migrations)
    this.relations = new Map(this.catalogue.relations)
    for (const [file, parsed] of this.parsed) {
      if (moduleOf(file, this.subAreas) !== RUNNER_MODULE) continue
      const created = new RegExp(
        `CREATE\\s+TABLE\\s+IF\\s+NOT\\s+EXISTS\\s+(?:public\\.)?"?(${NAME})"?`,
        'g',
      )
      const visit = (node) => {
        if (isSqlLiteral(node)) {
          for (const match of literalText(node).text.matchAll(created)) {
            if (!this.relations.has(match[1]))
              this.relations.set(match[1], { kind: 'table', runner: file })
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(parsed.source)
    }
    this.functionNames = new Set(this.catalogue.functions.keys())
    this.functionAccess = functionAccess(this.catalogue.functions, new Set(this.relations.keys()))
    this.owner = new Map()
    for (const [module, entry] of Object.entries(map.owners ?? {})) {
      for (const table of entry.tables ?? []) this.owner.set(table, module)
    }
    this.constants = this.schemaConstants()
    this.units = []
    for (const parsed of this.parsed.values()) this.scanFile(parsed)
    this.linkFragments()
  }

  moduleOf(file) {
    return moduleOf(file, this.subAreas)
  }

  /** Table and view constants declared in each `schema.ts`, keyed `<file>#<name>`. */
  schemaConstants() {
    const constants = new Map()
    for (const [file, parsed] of this.parsed) {
      if (!isSchema(file)) continue
      for (const [name, declaration] of parsed.declarations) {
        if (!ts.isVariableDeclaration(declaration) || !declaration.initializer) continue
        let call = declaration.initializer
        while (
          ts.isCallExpression(call) &&
          ts.isPropertyAccessExpression(call.expression) &&
          ts.isCallExpression(call.expression.expression)
        ) {
          call = call.expression.expression
        }
        if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) continue
        if (!['pgTable', 'pgView'].includes(call.expression.text)) continue
        const first = call.arguments[0]
        if (first && ts.isStringLiteralLike(first))
          constants.set(`${file}#${name}`, { file, name, relation: first.text, declaration })
      }
    }
    return constants
  }

  /** The schema constant an identifier refers to through a value import, if any. */
  tableConstant(parsed, identifier) {
    const resolution = resolveIdentifier(parsed, identifier)
    if (resolution.kind !== 'import' || resolution.binding.typeOnly || !resolution.binding.resolved)
      return null
    const found = resolveExport(
      this.parsed,
      resolution.binding.resolved,
      resolution.binding.imported,
    )
    if (!found) return null
    return this.constants.get(`${found.file}#${found.name}`) ?? null
  }

  isDrizzleImport(parsed, identifier) {
    const resolution = resolveIdentifier(parsed, identifier)
    return resolution.kind === 'import' && resolution.binding.specifier.startsWith('drizzle-orm')
  }

  /** Whether a call keeps a table constant passed to it inside the same Drizzle statement. */
  isBuilderCall(parsed, call) {
    const callee = call.expression
    if (ts.isIdentifier(callee)) return this.isDrizzleImport(parsed, callee)
    if (ts.isPropertyAccessExpression(callee)) {
      if (BUILDER_METHODS.has(callee.name.text)) return true
      let base = callee.expression
      while (ts.isPropertyAccessExpression(base)) base = base.expression
      return ts.isIdentifier(base) && this.isDrizzleImport(parsed, base)
    }
    return false
  }

  /** The outermost expression of the Drizzle statement a table constant reference belongs to. */
  drizzleRoot(parsed, reference) {
    let current = reference
    for (;;) {
      const parent = current.parent
      if (!parent) return current
      if (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent))
        current = parent
      else if (ts.isCallExpression(parent)) {
        if (parent.expression === current || this.isBuilderCall(parsed, parent)) current = parent
        else return current
      } else if (
        ts.isTaggedTemplateExpression(parent) ||
        ts.isTemplateSpan(parent) ||
        ts.isTemplateExpression(parent) ||
        ts.isParenthesizedExpression(parent) ||
        ts.isAsExpression(parent) ||
        ts.isNonNullExpression(parent) ||
        ts.isSatisfiesExpression(parent) ||
        ts.isTypeAssertionExpression(parent) ||
        ts.isPropertyAssignment(parent) ||
        ts.isShorthandPropertyAssignment(parent) ||
        ts.isSpreadAssignment(parent) ||
        ts.isObjectLiteralExpression(parent) ||
        ts.isSpreadElement(parent) ||
        ts.isConditionalExpression(parent) ||
        ts.isBinaryExpression(parent)
      ) {
        current = parent
      } else if (ts.isArrayLiteralExpression(parent)) {
        if (ts.isCallExpression(current)) return current
        current = parent
      } else return current
    }
  }

  /** Whether a node sits inside a `pgTable` or `pgView` declaration of its schema file. */
  inSchemaDeclaration(parsed, node) {
    if (!isSchema(parsed.file)) return false
    for (const constant of this.constants.values()) {
      if (
        constant.file === parsed.file &&
        (contains(constant.declaration, node) || constant.declaration === node)
      )
        return true
    }
    return false
  }

  scanFile(parsed) {
    const roots = []
    const references = []
    const visit = (node) => {
      if (ts.isIdentifier(node) && isValueReference(node)) {
        const constant = this.tableConstant(parsed, node)
        if (constant && !this.inSchemaDeclaration(parsed, node)) {
          references.push({ node, constant })
          roots.push(this.drizzleRoot(parsed, node))
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(parsed.source)
    const outer = [...new Set(roots)].filter(
      (root) => !roots.some((other) => other !== root && contains(other, root)),
    )
    const insideRoot = (node) => outer.some((root) => root === node || contains(root, node))
    for (const root of outer)
      this.units.push(
        this.drizzleUnit(
          parsed,
          root,
          references.filter(
            (reference) => contains(root, reference.node) || root === reference.node,
          ),
        ),
      )
    const literals = (node) => {
      if (isSqlLiteral(node) && !insideRoot(node) && !this.inSchemaDeclaration(parsed, node)) {
        this.rawUnits(parsed, node).forEach((unit) => this.units.push(unit))
      }
      ts.forEachChild(node, literals)
    }
    literals(parsed.source)
  }

  rawUnits(parsed, node) {
    const { text, spans } = literalText(node)
    if (COMMAND_LINE_ARGUMENT.test(text)) return []
    const units = []
    for (const command of splitCommands(text)) {
      if (RULE_EXEMPT.test(leadingSql(command.text))) continue
      const access = sqlAccess(command.text, this.relations, this.functionNames)
      const end = command.offset + command.text.length
      const spliced = spans
        .filter((span) => span.index >= command.offset && span.index < end)
        .map((span) => span.expression)
      const shape = normalise(command.text.split(PLACEHOLDER).join('${}'))
      units.push({
        kind: 'raw',
        file: parsed.file,
        parsed,
        node,
        line: lineOf(parsed.source, node.getStart()),
        fingerprint: hash(`raw:${shape}`),
        shape,
        reads: access.reads,
        writes: access.writes,
        calls: access.calls,
        locks: access.locks,
        constants: new Set(),
        splices: this.spliceReferences(parsed, spliced, false),
      })
    }
    return units
  }

  drizzleUnit(parsed, root, references) {
    const reads = new Set()
    const writes = new Set()
    const calls = new Set()
    const locks = []
    const constants = new Set()
    for (const { constant } of references) {
      constants.add(`${constant.file}#${constant.name}`)
      reads.add(constant.relation)
    }
    const visit = (node) => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const method = node.expression.name.text
        if (
          ['insert', 'update', 'delete'].includes(method) &&
          node.arguments[0] &&
          ts.isIdentifier(node.arguments[0])
        ) {
          const constant = this.tableConstant(parsed, node.arguments[0])
          if (constant) writes.add(constant.relation)
        }
        if (method === 'for')
          locks.push(
            `for(${node.arguments.map((argument) => this.shape(parsed, argument)).join(',')})`,
          )
      }
      if (
        ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateExpression(node)
      ) {
        if (isSqlLiteral(node)) {
          const access = sqlAccess(literalText(node).text, this.relations, this.functionNames)
          access.reads.forEach((relation) => reads.add(relation))
          access.writes.forEach((relation) => writes.add(relation))
          access.calls.forEach((name) => calls.add(name))
          locks.push(...access.locks)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(root)
    writes.forEach((relation) => reads.delete(relation))
    const shape = this.shape(parsed, root)
    return {
      kind: 'drizzle',
      file: parsed.file,
      parsed,
      node: root,
      line: lineOf(parsed.source, root.getStart()),
      fingerprint: hash(`drizzle:${shape}`),
      shape,
      reads,
      writes,
      calls,
      locks,
      constants,
      splices: this.spliceReferences(parsed, [root], true),
    }
  }

  /** A Drizzle statement's shape: methods, table constants, columns and literals, not free names. */
  shape(parsed, node) {
    if (ts.isIdentifier(node)) {
      const constant = this.tableConstant(parsed, node)
      if (constant) return `T:${constant.name}`
      const resolution = resolveIdentifier(parsed, node)
      // A helper is named the same whether it is declared here or imported, so moving it to a
      // repository keeps its callers' fingerprints.
      if (resolution.kind === 'import') return `R:${resolution.binding.imported}`
      if (resolution.kind === 'top') return `R:${node.text}`
      if (resolution.kind === 'global') return `G:${node.text}`
      return '_'
    }
    if (ts.isPrivateIdentifier(node)) return node.text
    if (ts.isPropertyAccessExpression(node))
      return `${this.shape(parsed, node.expression)}.${node.name.text}`
    if (ts.isCallExpression(node))
      return `${this.shape(parsed, node.expression)}(${node.arguments.map((argument) => this.shape(parsed, argument)).join(',')})`
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
      return JSON.stringify(normalise(node.text))
    if (ts.isNumericLiteral(node) || ts.isBigIntLiteral(node)) return node.text
    if (ts.isTemplateExpression(node)) {
      return `\`${normalise(node.head.text)}${node.templateSpans.map((span) => `\${${this.shape(parsed, span.expression)}}${normalise(span.literal.text)}`).join('')}\``
    }
    if (ts.isTaggedTemplateExpression(node))
      return `${this.shape(parsed, node.tag)}${this.shape(parsed, node.template)}`
    if (ts.isPropertyAssignment(node))
      return `${node.name.getText(parsed.source)}:${this.shape(parsed, node.initializer)}`
    if (ts.isShorthandPropertyAssignment(node))
      return `${node.name.text}:${this.shape(parsed, node.name)}`
    if (
      node.kind === ts.SyntaxKind.TrueKeyword ||
      node.kind === ts.SyntaxKind.FalseKeyword ||
      node.kind === ts.SyntaxKind.NullKeyword
    ) {
      return node.getText(parsed.source)
    }
    const children = []
    ts.forEachChild(node, (child) => {
      children.push(this.shape(parsed, child))
    })
    const token = ts.isBinaryExpression(node) ? node.operatorToken.getText(parsed.source) : ''
    return `${ts.SyntaxKind[node.kind]}${token}(${children.join(',')})`
  }

  /**
   * The top-level declarations a statement splices in: names and calls in its interpolations or
   * builder chain, followed through local variables whose initializer is not a statement itself.
   */
  spliceReferences(parsed, expressions, intoLiterals) {
    const found = new Map()
    const seen = new Set()
    const visit = (node) => {
      if (ts.isAwaitExpression(node)) return
      if (
        !intoLiterals &&
        node !== undefined &&
        (ts.isTemplateExpression(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
        isSqlLiteral(node)
      )
        return
      if (ts.isIdentifier(node) && isValueReference(node)) {
        const resolution = resolveIdentifier(parsed, node)
        if (resolution.kind === 'top') {
          found.set(`${parsed.file}#${resolution.name}`, {
            file: parsed.file,
            name: resolution.name,
          })
        } else if (
          resolution.kind === 'import' &&
          resolution.binding.resolved &&
          !resolution.binding.typeOnly
        ) {
          const target = resolveExport(
            this.parsed,
            resolution.binding.resolved,
            resolution.binding.imported,
          )
          if (target && !this.constants.has(`${target.file}#${target.name}`))
            found.set(`${target.file}#${target.name}`, target)
        } else if (resolution.kind === 'local' && !seen.has(resolution.declaration)) {
          seen.add(resolution.declaration)
          const initializer = ts.isVariableDeclaration(resolution.declaration)
            ? resolution.declaration.initializer
            : null
          if (initializer && !this.holdsStatement(initializer) && !awaits(initializer))
            visit(initializer)
        }
      }
      ts.forEachChild(node, visit)
    }
    for (const expression of expressions) {
      if (
        !intoLiterals &&
        (ts.isTemplateExpression(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) &&
        isSqlLiteral(expression)
      )
        continue
      visit(expression)
    }
    return [...found.values()]
  }

  holdsStatement(node) {
    let holds = false
    const visit = (child) => {
      if (holds) return
      if (
        isSqlLiteral(child) &&
        /\b(?:SELECT|INSERT|UPDATE|DELETE|FROM)\b/.test(literalText(child).text)
      )
        holds = true
      else ts.forEachChild(child, visit)
    }
    visit(node)
    return holds
  }

  /** Finds fragment producers and the statements that splice them, through nested producers. */
  linkFragments() {
    const byDeclaration = new Map()
    for (const unit of this.units) {
      const top = topLevelOf(unit.parsed, unit.node)
      unit.declaration = top ? `${unit.file}#${top.name}` : null
      unit.function = top ? top.name : '<module>'
      if (!unit.declaration) continue
      if (!byDeclaration.has(unit.declaration)) byDeclaration.set(unit.declaration, [])
      byDeclaration.get(unit.declaration).push(unit)
    }
    const direct = (unit) => unit.reads.size + unit.writes.size + unit.calls.size > 0
    const producers = new Set()
    for (const [declaration, units] of byDeclaration)
      if (units.some(direct)) producers.add(declaration)
    const splicesProducer = (unit) =>
      unit.splices.some((target) => {
        const key = `${target.file}#${target.name}`
        return key !== unit.declaration && producers.has(key)
      })
    for (let changed = true; changed;) {
      changed = false
      for (const [declaration, units] of byDeclaration) {
        if (!producers.has(declaration) && units.some(splicesProducer)) {
          producers.add(declaration)
          changed = true
        }
      }
    }
    for (const unit of this.units) unit.relevant = direct(unit) || splicesProducer(unit)
    this.producers = new Map()
    for (const declaration of producers) {
      const units = byDeclaration.get(declaration).filter((unit) => unit.relevant)
      const [file, name] = declaration.split('#')
      const owner = this.moduleOf(file)
      const constants = new Set()
      for (const unit of units) {
        for (const key of unit.constants) {
          if (this.owner.get(this.constants.get(key).relation) !== owner)
            constants.add(this.constants.get(key).name)
        }
      }
      this.producers.set(declaration, {
        file,
        name,
        owner,
        fingerprint: hash(
          units
            .map((unit) => unit.fingerprint)
            .sort()
            .join('\n'),
        ),
        constants: sortedUnique(constants),
      })
    }
    this.edges = []
    for (const unit of this.units) {
      if (!unit.relevant) continue
      for (const target of unit.splices) {
        const key = `${target.file}#${target.name}`
        if (key === unit.declaration || !this.producers.has(key)) continue
        this.edges.push({ producer: this.producers.get(key), producerKey: key, consumer: unit })
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// The check

function relationsOf(unit) {
  return sortedUnique([...unit.reads, ...unit.writes])
}

function accessOf(unit) {
  if (unit.writes.size > 0) return 'write'
  if (unit.locks.length > 0) return 'lock'
  return 'read'
}

/** Builds every check result from a tree: statements, failures and the statements no entry covers. */
function analyse({ files, migrations, map }) {
  const tree = new Tree({ files, migrations, map })
  const failures = []
  const fail = (kind, detail) => failures.push({ kind, ...detail })
  const ownerOf = (relation) => tree.owner.get(relation) ?? '?'
  // Every module's move is complete, so the map has no list of what is still to move.
  for (const retired of ['legacy', 'migratedModules'])
    if (retired in map)
      fail('retired-key', {
        message: `the map no longer takes ${retired}: every statement is in its owner's repository or a listed exception`,
      })

  // The map names every relation once, and only relations the migrations or the runner create.
  const mapped = new Map()
  for (const [module, entry] of Object.entries(map.owners ?? {})) {
    if (!tree.modules.has(module))
      fail('owner-module', {
        module,
        message: `owner ${module} is not a module of intake-server/src`,
      })
    for (const table of entry.tables ?? []) {
      if (mapped.has(table))
        fail('owner-duplicate', {
          table,
          message: `${table} has two owners: ${mapped.get(table)} and ${module}`,
        })
      mapped.set(table, module)
    }
    for (const table of Object.keys(entry.decisions ?? {})) {
      if (!(entry.tables ?? []).includes(table))
        fail('owner-decision', {
          table,
          message: `${module}'s decision names ${table}, which it does not own`,
        })
    }
  }
  for (const [relation, source] of tree.relations) {
    if (!mapped.has(relation))
      fail('unmapped-relation', {
        table: relation,
        message: `${relation} (${source.migration ?? source.runner}) has no owner in the map`,
      })
  }
  for (const relation of mapped.keys()) {
    if (!tree.relations.has(relation))
      fail('stale-owner', {
        table: relation,
        message: `the map names ${relation}, which no migration or the runner creates`,
      })
  }

  // Stored functions the application calls have entries that match the migrations.
  const called = new Map()
  for (const unit of tree.units)
    for (const name of unit.calls) if (!called.has(name)) called.set(name, unit)
  const functionEntries = map.functions ?? {}
  for (const [name, unit] of called) {
    const entry = functionEntries[name]
    const computed = tree.functionAccess.get(name)
    if (!entry) {
      fail('unmapped-function', {
        file: unit.file,
        line: unit.line,
        message: `${name}() is called but has no functions entry`,
      })
    } else if (
      !sameList(entry.reads, computed.reads) ||
      !sameList(entry.writes, computed.writes) ||
      entry.migration !== computed.migration
    ) {
      fail('function-mismatch', {
        message: `${name}()'s entry does not match ${computed.migration}: reads ${computed.reads.join(', ') || 'none'}; writes ${computed.writes.join(', ') || 'none'}`,
      })
    }
  }
  for (const name of Object.keys(functionEntries)) {
    if (!called.has(name))
      fail('stale-function', {
        message: `functions entry ${name}() is not called by the application`,
      })
  }

  // Each statement's relations, including those of the stored functions it calls.
  for (const unit of tree.units) {
    for (const name of unit.calls) {
      const entry = functionEntries[name]
      if (!entry) continue
      entry.reads.forEach((relation) => unit.reads.add(relation))
      entry.writes.forEach((relation) => unit.writes.add(relation))
    }
    unit.writes.forEach((relation) => unit.reads.delete(relation))
    unit.module = tree.moduleOf(unit.file)
    unit.relations = relationsOf(unit)
    unit.owners = sortedUnique(unit.relations.map(ownerOf))
    unit.access = accessOf(unit)
    unit.joined = unit.owners.length > 1
    unit.foreignConstants = sortedUnique(
      [...unit.constants]
        .map((key) => tree.constants.get(key))
        .filter((constant) => ownerOf(constant.relation) !== unit.module)
        .map((constant) => constant.name),
    )
  }

  // Exempt entries match any statement, table-free ones included, before they are dropped.
  const key = (file, fingerprint) => `${file}\0${fingerprint}`
  const groups = new Map()
  for (const unit of tree.units) {
    const unitKey = key(unit.file, unit.fingerprint)
    if (!groups.has(unitKey)) groups.set(unitKey, [])
    groups.get(unitKey).push(unit)
  }
  // Each statement is claimed by one exempt entry, so a duplicate entry matches nothing.
  const exempted = new Set()
  const unclaimed = new Map([...groups].map(([unitKey, group]) => [unitKey, [...group]]))
  for (const entry of map.exempt ?? []) {
    const group = unclaimed.get(key(entry.file, entry.fingerprint)) ?? []
    const taken = group.splice(0, Math.max(0, entry.count))
    if (
      !Number.isInteger(entry.count) ||
      entry.count < 1 ||
      taken.length !== entry.count ||
      group.length > 0
    ) {
      fail('exempt-count', {
        file: entry.file,
        message: `exempt entry ${entry.fingerprint} expects ${entry.count} statement(s) and matches ${taken.length + group.length}`,
      })
    }
    taken.forEach((unit) => exempted.add(unit))
    group.forEach((unit) => exempted.add(unit))
    group.length = 0
  }

  const listedProducers = new Map()
  for (const entry of map.fragments ?? [])
    listedProducers.set(`${entry.producer.owner}\0${entry.producer.fingerprint}`, entry)
  const statements = tree.units.filter(
    (unit) => unit.relevant && unit.relations.length > 0 && !exempted.has(unit),
  )
  const needing = []
  for (const unit of statements) {
    if (isSchema(unit.file)) {
      fail(
        'schema-statement',
        describe(unit, 'a schema.ts file holds table and view declarations only'),
      )
      continue
    }
    if (isRepository(unit.file)) {
      if (!unit.joined && unit.owners[0] === unit.module) continue
      const producer = unit.declaration ? tree.producers.get(unit.declaration) : null
      if (
        producer &&
        producer.owner === unit.module &&
        listedProducers.has(`${producer.owner}\0${producer.fingerprint}`)
      )
        continue
    }
    needing.push(unit)
  }

  const needGroups = new Map()
  for (const unit of needing) {
    const unitKey = key(unit.file, unit.fingerprint)
    if (!needGroups.has(unitKey)) needGroups.set(unitKey, [])
    needGroups.get(unitKey).push(unit)
  }
  const consume = (entry, list) => {
    if (!Number.isInteger(entry.count) || entry.count < 1) {
      fail(`${list}-count`, {
        file: entry.file,
        message: `${list} entry ${entry.fingerprint} has count ${entry.count}; counts are positive integers`,
      })
      return []
    }
    const group = needGroups.get(key(entry.file, entry.fingerprint)) ?? []
    const taken = group.splice(0, entry.count)
    if (taken.length < entry.count) {
      fail(`${list}-count`, {
        file: entry.file,
        message: `${list} entry ${entry.fingerprint} expects ${entry.count} statement(s) and matches ${taken.length}`,
      })
    }
    return taken
  }
  for (const entry of map.joined ?? []) {
    const taken = consume(entry, 'joined')
    if (taken.length === 0) continue
    const unit = taken[0]
    if (!isRepository(entry.file))
      fail('joined-file', describe(unit, 'a joined statement lives in a *.repository.ts file'))
    if (!unit.joined)
      fail('joined-single', describe(unit, 'a joined entry names a single-owner statement'))
    if (
      unit.access === 'write' &&
      !sortedUnique([...unit.writes].map(ownerOf)).includes(unit.module)
    ) {
      fail(
        'joined-write-owner',
        describe(unit, "a joined write lives in its written table's owner"),
      )
    }
    const tables = Object.fromEntries(
      unit.relations.map((relation) => [relation, ownerOf(relation)]),
    )
    if (
      JSON.stringify(entry.tables) !== JSON.stringify(tables) ||
      entry.access !== unit.access ||
      !sameList(entry.constants, unit.foreignConstants) ||
      !sameList(entry.locks, unit.locks)
    ) {
      fail('joined-mismatch', describe(unit, 'the joined entry does not match the statement'))
    }
  }
  const unlisted = []
  for (const group of needGroups.values()) {
    for (const unit of group) {
      unlisted.push(unit)
      fail(
        'unlisted-statement',
        describe(
          unit,
          unit.joined
            ? 'a joined statement outside a listed joined entry'
            : `outside ${unit.owners[0]}'s *.repository.ts files`,
        ),
      )
    }
  }

  // Fragment edges match the map exactly.
  // TODO(#823): producers group by owner and fingerprint, so a same-module copy passes as the original.
  // TODO(#918): a producer called inside a helper's standalone condition gets no edge.
  const computedEdges = new Map()
  for (const edge of tree.edges) {
    const producerKey = `${edge.producer.owner}\0${edge.producer.fingerprint}`
    if (!computedEdges.has(producerKey))
      computedEdges.set(producerKey, { producer: edge.producer, consumers: new Map() })
    const consumerKey = `${edge.consumer.fingerprint}\0${edge.consumer.file}`
    const consumers = computedEdges.get(producerKey).consumers
    if (!consumers.has(consumerKey)) consumers.set(consumerKey, { unit: edge.consumer, count: 0 })
    consumers.get(consumerKey).count += 1
  }
  const listedEdgeFiles = new Map()
  for (const entry of map.fragments ?? []) {
    const producerKey = `${entry.producer.owner}\0${entry.producer.fingerprint}`
    const computed = computedEdges.get(producerKey)
    if (!computed) {
      fail('fragment-stale', {
        file: entry.producer.file,
        message: `fragment producer ${entry.producer.name} (${entry.producer.fingerprint}) matches nothing`,
      })
      continue
    }
    if (
      computed.producer.file !== entry.producer.file ||
      computed.producer.name !== entry.producer.name
    ) {
      fail('fragment-mismatch', {
        file: computed.producer.file,
        message: `fragment producer ${entry.producer.fingerprint} is ${computed.producer.name} in ${computed.producer.file}`,
      })
    }
    if (!sameList(computed.producer.constants, entry.constants)) {
      fail('fragment-mismatch', {
        file: computed.producer.file,
        message: `fragment producer ${computed.producer.name} uses foreign constants ${computed.producer.constants.join(', ') || 'none'}`,
      })
    }
    const remaining = new Map(
      [...computed.consumers].map(([consumerKey, value]) => [consumerKey, { ...value }]),
    )
    for (const consumer of entry.consumers ?? []) {
      const consumerKey = `${consumer.fingerprint}\0${consumer.file}`
      const found = remaining.get(consumerKey)
      if (!found || found.count !== consumer.count) {
        fail('fragment-count', {
          file: consumer.file,
          message: `fragment consumer ${consumer.fingerprint} of ${entry.producer.name} expects ${consumer.count} and matches ${found?.count ?? 0}`,
        })
      }
      if (found) {
        remaining.delete(consumerKey)
        if (!listedEdgeFiles.has(consumer.file)) listedEdgeFiles.set(consumer.file, new Map())
        const byProducer = listedEdgeFiles.get(consumer.file)
        if (!byProducer.has(computed.producer.file))
          byProducer.set(computed.producer.file, new Set())
        byProducer.get(computed.producer.file).add(computed.producer.name)
      }
    }
    for (const { unit } of remaining.values()) {
      fail(
        'fragment-unlisted',
        describe(
          unit,
          `splices ${computed.producer.name} (${computed.producer.file}) without a fragments edge`,
        ),
      )
    }
    computedEdges.delete(producerKey)
  }
  for (const { producer, consumers } of computedEdges.values()) {
    for (const { unit } of consumers.values())
      fail(
        'fragment-unlisted',
        describe(unit, `splices ${producer.name} (${producer.file}) without a fragments edge`),
      )
  }

  // A repository runs on its caller's connection: no services, routes, transaction or authority.
  const repositoryImport = (file, record) => {
    const values = record.named.filter((named) => !named.typeOnly).map((named) => named.imported)
    const whole = Boolean(record.namespace) || record.named.length === 0
    const forbiddenFile = (target) =>
      /\.service\.ts$/.test(target) ||
      path.posix.basename(target) === 'routes.ts' ||
      target === AUTHORITY_FILE
    // A name re-exported from elsewhere, such as an alias of `transaction`, counts as its origin.
    // TODO(#817): a whole-module import of such a re-exporting file is not resolved.
    const forbiddenName = (name) => {
      const origin = resolveExport(tree.parsed, record.resolved, name)
      if (!origin) return false
      return (
        forbiddenFile(origin.file) ||
        (origin.file === DATABASE_FILE && origin.name === 'transaction')
      )
    }
    const refused = forbiddenFile(record.resolved)
      ? whole || values.length > 0
      : record.resolved === DATABASE_FILE
        ? whole || values.includes('transaction')
        : values.some(forbiddenName)
    if (refused) {
      fail('repository-import', {
        file,
        line: record.line,
        access: 'import',
        message: `imports ${record.specifier}; a repository runs on its caller's connection and calls no services, routes, transaction or db/authority.ts`,
      })
    }
  }

  // Imports: another module's repositories and table constants only where an entry allows them.
  const allowedConstants = new Map()
  const allow = (file, names) => {
    if (!allowedConstants.has(file)) allowedConstants.set(file, new Set())
    for (const name of names ?? []) allowedConstants.get(file).add(name)
  }
  for (const entry of map.joined ?? []) allow(entry.file, entry.constants)
  for (const entry of map.fragments ?? []) allow(entry.producer.file, entry.constants)
  for (const [file, parsed] of tree.parsed) {
    const module = tree.moduleOf(file)
    for (const record of parsed.imports) {
      if (!record.resolved || record.typeOnly) continue
      if (isRepository(file) && !isRepository(record.resolved)) repositoryImport(file, record)
      if (isSchema(record.resolved) && tree.parsed.has(record.resolved)) {
        if (record.namespace) {
          if (!(
            file === DATABASE_FILE &&
            record.resolved === DATABASE_SCHEMA &&
            !record.reexport
          )) {
            fail('schema-namespace', {
              file,
              line: record.line,
              message: `imports ${record.specifier} as a namespace; only ${DATABASE_FILE} may, to register its tables`,
            })
          }
          continue
        }
        for (const named of record.named) {
          if (named.typeOnly) continue
          const constant = tree.constants.get(`${record.resolved}#${named.imported}`)
          if (!constant) continue
          if (file === DATABASE_FILE && record.resolved === DATABASE_SCHEMA) {
            fail('database-schema-import', {
              file,
              line: record.line,
              message: `${DATABASE_FILE} imports ./schema.ts only as a namespace`,
            })
            continue
          }
          const owner = ownerOf(constant.relation)
          if (owner === module || isSchema(file)) continue
          if (!allowedConstants.get(file)?.has(constant.name)) {
            fail('foreign-constant', {
              file,
              line: record.line,
              table: constant.relation,
              owner,
              access: 'import',
              message: `imports ${owner}'s table constant ${constant.name} with no joined or fragment entry naming it`,
            })
          }
        }
      } else if (isRepository(record.resolved)) {
        // TODO(#826): an import through a plain file that re-exports a repository function passes.
        const target = tree.moduleOf(record.resolved)
        if (target === module || target === SHARED_MODULE) continue
        const producers = listedEdgeFiles.get(file)?.get(record.resolved)
        const values = record.named.filter((named) => !named.typeOnly)
        const typesOnly = !record.namespace && record.named.length > 0 && values.length === 0
        if (typesOnly) continue
        const unlisted = values.filter((named) => !producers?.has(named.imported))
        if (!producers || record.namespace || unlisted.length > 0 || values.length === 0) {
          const names = unlisted.map((named) => named.imported).join(', ')
          fail('foreign-repository', {
            file,
            line: record.line,
            owner: target,
            access: 'import',
            message: producers
              ? `imports ${names || 'the whole of'} ${record.specifier}, which no fragments edge of this file names`
              : `imports ${record.specifier}, another module's repository, with no fragments edge`,
          })
        }
      }
    }
  }

  writtenValueFailures(tree, fail)

  return { tree, failures, statements, unlisted }
}

// ---------------------------------------------------------------------------------------------
// Written values

/** A row's own counter, by its column name: the only columns a repository may step. */
const COUNTER = /(version|revision|count|attempts?|seq|sequence|generation|head)$/i

/**
 * SQL as tokens: `param` (`$1` or a spliced `${}`), `string`, `number`, `word` (a name, lower
 * case, dots kept) and `op`. A cast joins the value before it, so `$1::text` is one `param`.
 */
function sqlTokens(text) {
  const tokens = []
  const pattern =
    /\s+|(\$\{!\})|(\$\d+|\$\{\})|('(?:[^']|'')*')|(\d+(?:\.\d+)?)|((?:"[^"]+"|[a-z_][a-z0-9_]*)(?:\.(?:"[^"]+"|[a-z_][a-z0-9_]*))*)|(::|=>|<>|<=|>=|\|\||[()=,;+\-*/<>])|(.)/giy
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const [, computed, param, string, number, word, op, other] = match
    // A value the repository computed and bound: never a parameter.
    if (computed) tokens.push({ kind: 'computed', text: computed })
    else if (param) tokens.push({ kind: 'param', text: param })
    else if (string) tokens.push({ kind: 'string', text: string })
    else if (number) tokens.push({ kind: 'number', text: number })
    else if (word) tokens.push({ kind: 'word', text: word.replaceAll('"', '').toLowerCase() })
    else if (op ?? other) tokens.push({ kind: 'op', text: op ?? other })
  }
  // Fold each cast into the value it follows: `::`, a type name and an optional `[]` or `(n)`.
  const folded = []
  for (let at = 0; at < tokens.length; at += 1) {
    const token = tokens[at]
    if (token.text === '::' && folded.length > 0 && tokens[at + 1]?.kind === 'word') {
      at += 1
      while (
        tokens[at + 1]?.kind === 'word' &&
        /^(precision|varying|zone|with|without|time)$/.test(tokens[at + 1].text)
      )
        at += 1
      if (tokens[at + 1]?.text === '(' && tokens[at + 3]?.text === ')') at += 3
      if (tokens[at + 1]?.text === '[' || tokens[at + 1]?.text === '[]') at += 1
      if (tokens[at + 1]?.text === ']') at += 1
      folded[folded.length - 1] = { ...folded[folded.length - 1], cast: true }
    } else folded.push(token)
  }
  return folded
}

const is = (token, text) => token !== undefined && token.kind !== 'string' && token.text === text

/** Splits tokens at each top-level comma. */
function tokenList(tokens) {
  const parts = [[]]
  let depth = 0
  for (const token of tokens) {
    if (is(token, '(')) depth += 1
    if (is(token, ')')) depth -= 1
    if (is(token, ',') && depth === 0) parts.push([])
    else parts[parts.length - 1].push(token)
  }
  return parts.filter((part) => part.length > 0)
}

/** The tokens inside the parentheses that open at `start`, and the index after their close. */
function group(tokens, start) {
  let depth = 0
  for (let at = start; at < tokens.length; at += 1) {
    if (is(tokens[at], '(')) depth += 1
    if (is(tokens[at], ')')) depth -= 1
    if (depth === 0) return { inner: tokens.slice(start + 1, at), end: at + 1 }
  }
  return { inner: tokens.slice(start + 1), end: tokens.length }
}

/** Drops parentheses that wrap the whole expression. */
function unwrapped(tokens) {
  let current = tokens
  for (;;) {
    if (is(current[0], '(') && group(current, 0).end === current.length) {
      current = current.slice(1, -1)
      continue
    }
    // `CAST(x AS type)` is `x::type`.
    const cast =
      is(current[0], 'cast') && is(current[1], '(') && group(current, 1).end === current.length
        ? group(current, 1).inner
        : undefined
    const as = cast?.findIndex((token) => is(token, 'as')) ?? -1
    if (as !== 1) return current
    current = [{ ...cast[0], cast: true }]
  }
}

const columnName = (token) => token.text.split('.').pop()
const single = (tokens) => {
  const plain = unwrapped(tokens)
  return plain.length === 1 ? plain[0] : undefined
}
const isParameter = (tokens) => single(tokens)?.kind === 'param'
const isNull = (tokens) => is(single(tokens), 'null')
const isColumn = (tokens) => single(tokens)?.kind === 'word' && !single(tokens).cast
const isCall = (tokens, name) =>
  tokens[0]?.kind === 'word' &&
  (name === undefined || tokens[0].text === name) &&
  is(tokens[1], '(') &&
  group(tokens, 1).end === tokens.length

/**
 * Whether a written value is a parameter or a storage shape the guidelines name. `column` is the
 * column written, when the statement names it; `statement` holds the whole statement's tokens.
 */
function storageShape(value, { column: written, cleared, statement }) {
  const tokens = unwrapped(value)
  // Drizzle names a column in camel case; tokens are lower case.
  const column = written?.toLowerCase()
  const own = (token) =>
    column !== undefined && token.kind === 'word' && columnName(token) === column
  if (isParameter(tokens) || isNull(tokens)) return true
  if (isCall(tokens, 'now') || isCall(tokens, 'clock_timestamp')) return tokens.length === 3
  if (tokens.length === 1 && tokens[0].kind === 'word' && tokens[0].text.startsWith('excluded.'))
    return true
  // One column copied to another in the statement that clears the first.
  if (isColumn(tokens)) return cleared.has(columnName(tokens[0]))
  // A step of one, or of a bound amount, on the row's own counter.
  if (tokens.length === 3 && own(tokens[0]) && (is(tokens[1], '+') || is(tokens[1], '-')))
    return (
      COUNTER.test(column) &&
      ((tokens[2].kind === 'number' && tokens[2].text === '1') || tokens[2].kind === 'param')
    )
  if (isCall(tokens, 'coalesce')) {
    const parts = tokenList(group(tokens, 1).inner)
    const keeps = (kept, given) => isColumn(kept) && own(single(kept)) && isParameter(given)
    return parts.length === 2 && (keeps(parts[0], parts[1]) || keeps(parts[1], parts[0]))
  }
  if (is(tokens[0], 'case') && is(tokens[tokens.length - 1], 'end')) {
    const results = []
    let depth = 0
    let result
    for (const token of tokens.slice(1)) {
      if (is(token, '(')) depth += 1
      if (is(token, ')')) depth -= 1
      const keyword = depth === 0 && token.kind === 'word' ? token.text : undefined
      if (keyword === 'then' || keyword === 'else') result = []
      else if (keyword === 'when' || keyword === 'end') {
        if (result) results.push(result)
        result = undefined
      } else result?.push(token)
    }
    // A `CASE` on the row that picks between parameters, or clears or keeps the column.
    return (
      results.length > 0 &&
      results.every(
        (part) => isParameter(part) || isNull(part) || (isColumn(part) && own(single(part))),
      )
    )
  }
  // A watermark from the rows the same statement deletes.
  if (isCall(tokens, 'greatest')) {
    const parts = tokenList(group(tokens, 1).inner)
    const subquery = parts[1] ? unwrapped(parts[1]) : []
    return (
      parts.length === 2 &&
      isColumn(parts[0]) &&
      own(single(parts[0])) &&
      is(subquery[0], 'select') &&
      subquery.every((token) => token.kind === 'word' || token.kind === 'op') &&
      statement.some((token) => is(token, 'delete'))
    )
  }
  // A delay that grows with the row's own counter, with only bound numbers.
  if (
    isCall(tokens.slice(0, 3)) &&
    is(tokens[0], 'now') &&
    is(tokens[3], '+') &&
    is(tokens[4], 'make_interval')
  ) {
    const delay = tokens.slice(5)
    const stepped = delay.some(
      (token, at) =>
        token.kind === 'word' &&
        COUNTER.test(token.text) &&
        is(delay[at + 1], '+') &&
        delay[at + 2]?.text === '1',
    )
    const shaped = delay.every(
      (token, at) =>
        token.kind === 'param' ||
        token.kind === 'op' ||
        (token.kind === 'number' && token.text === '1' && is(delay[at - 1], '+')) ||
        (token.kind === 'word' &&
          (/^(secs|mins|hours|least|greatest|power)$/.test(token.text) ||
            COUNTER.test(token.text))),
    )
    return stepped && shaped
  }
  // A function of parameters alone, such as a stored function or a digest.
  if (isCall(tokens)) {
    const parts = tokenList(group(tokens, 1).inner)
    return !/^(coalesce|greatest|least|now)$/.test(tokens[0].text) && parts.every(isParameter)
  }
  return false
}

const shown = (tokens) => tokens.map((token) => token.text).join(' ')

/** Every written value of a raw statement that is no parameter and no named shape. */
function rawWrittenValues(text) {
  const found = []
  const statement = sqlTokens(text)
  for (let at = 0; at < statement.length; at += 1) {
    if (is(statement[at], 'set')) {
      // A `SET` list runs to the keyword that ends it outside any parentheses.
      let depth = 0
      let end = at + 1
      for (; end < statement.length; end += 1) {
        const token = statement[end]
        if (is(token, '(')) depth += 1
        if (is(token, ')')) depth -= 1
        if (
          depth < 0 ||
          (depth === 0 &&
            /^(where|returning|from|;)$/.test(token.kind === 'string' ? '' : token.text))
        )
          break
      }
      const pairs = []
      for (const item of tokenList(statement.slice(at + 1, end))) {
        const equals = item.findIndex((token, index) => {
          const before = item.slice(0, index)
          const open =
            before.filter((t) => is(t, '(')).length - before.filter((t) => is(t, ')')).length
          return open === 0 && is(token, '=')
        })
        if (equals < 0) {
          // A spliced constant is checked where it is written.
          if (!isParameter(item)) found.push(shown(item))
          continue
        }
        const target = item.slice(0, equals)
        const value = item.slice(equals + 1)
        if (is(target[0], '(')) {
          // A tuple assignment pairs each column with its value.
          const columns = tokenList(group(target, 0).inner)
          const values =
            is(value[0], '(') && group(value, 0).end === value.length
              ? tokenList(group(value, 0).inner)
              : []
          if (values.length !== columns.length) found.push(shown(item))
          else columns.forEach((column, index) => pairs.push([column, values[index]]))
        } else pairs.push([target, value])
      }
      const cleared = new Set(
        pairs
          .filter(([, value]) => isNull(unwrapped(value)))
          .map(([target]) => columnName(target[target.length - 1])),
      )
      for (const [target, value] of pairs) {
        const column = columnName(target[target.length - 1])
        if (!storageShape(value, { column, cleared, statement }))
          found.push(`${column}=${shown(value)}`)
      }
      at = end - 1
    } else if (is(statement[at], 'values') && is(statement[at + 1], '(')) {
      // Every row of the list, not only the first.
      let next = at + 1
      while (is(statement[next], '(')) {
        const row = group(statement, next)
        for (const value of tokenList(row.inner))
          if (!storageShape(value, { column: undefined, cleared: new Set(), statement }))
            found.push(shown(value))
        next = is(statement[row.end], ',') ? row.end + 1 : row.end
        if (!is(statement[row.end], ',')) break
      }
      at = next - 1
    }
  }
  return found
}

/**
 * An `sql` template as SQL text: a schema column by name, a value the repository computed as
 * `${!}`, and any other bound value as `${}`.
 */
function sqlTemplateText(template, schemaNames) {
  if (ts.isNoSubstitutionTemplateLiteral(template)) return template.text
  let text = template.head.text
  for (const span of template.templateSpans) {
    const value = span.expression
    const column =
      ts.isPropertyAccessExpression(value) &&
      ts.isIdentifier(value.expression) &&
      schemaNames.has(value.expression.text)
    const computed = !column && drizzleWrittenValues(value, schemaNames).length > 0
    text += (column ? value.name.text : computed ? '${!}' : '${}') + span.literal.text
  }
  return text
}

function isLiteralNode(node) {
  return (
    ts.isStringLiteral(node) ||
    ts.isNumericLiteral(node) ||
    ts.isBigIntLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateExpression(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    (ts.isPrefixUnaryExpression(node) && isLiteralNode(node.operand))
  )
}

/** The declaration a name in a repository function refers to, unless it is a parameter. */
function localInitializer(name) {
  for (let scope = name.parent; scope; scope = scope.parent) {
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue
    for (const statement of scope.statements) {
      if (!ts.isVariableStatement(statement)) continue
      for (const declaration of statement.declarationList.declarations)
        if (ts.isIdentifier(declaration.name) && declaration.name.text === name.text)
          return declaration.initializer
    }
  }
  return undefined
}

/** Why a Drizzle written value is refused, for each refused part of it. */
function drizzleWrittenValues(
  node,
  schemaNames,
  column,
  found = [],
  seen = new Set(),
  cleared = new Set(),
) {
  const refuse = (why, at = node) =>
    found.push(`${why}: ${at.getText().replace(/\s+/g, ' ').slice(0, 60)}`)
  const inside = (child, key = column, nulled = cleared) =>
    drizzleWrittenValues(child, schemaNames, key, found, seen, nulled)
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSpreadElement(node)
  ) {
    inside(node.expression)
  } else if (ts.isObjectLiteralExpression(node)) {
    // The columns this assignment clears, for a copy made in the same statement.
    const nulled = new Set(
      node.properties
        .filter(
          (property) =>
            ts.isPropertyAssignment(property) &&
            property.initializer.kind === ts.SyntaxKind.NullKeyword,
        )
        .map((property) => property.name.getText().toLowerCase()),
    )
    for (const property of node.properties)
      if (ts.isPropertyAssignment(property))
        inside(property.initializer, property.name.getText(), nulled)
      else if (ts.isShorthandPropertyAssignment(property))
        inside(property.name, property.name.text, nulled)
      else if (ts.isSpreadAssignment(property)) inside(property.expression)
  } else if (ts.isArrayLiteralExpression(node)) {
    node.elements.forEach((element) => inside(element))
  } else if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    // The rows a mapper builds.
    if (ts.isBlock(node.body)) {
      const visit = (child) => {
        if (ts.isReturnStatement(child) && child.expression) inside(child.expression)
        else if (!ts.isFunctionLike(child)) ts.forEachChild(child, visit)
      }
      visit(node.body)
    } else inside(node.body)
  } else if (ts.isCallExpression(node)) {
    // `rows.map(...)` and `Array.from(..., ...)` build the rows written.
    const mapper = node.arguments.find(
      (argument) => ts.isArrowFunction(argument) || ts.isFunctionExpression(argument),
    )
    if (mapper) inside(mapper)
  } else if (ts.isIdentifier(node)) {
    // A value built in the repository is checked where it is built; a parameter is the service's.
    const initializer = localInitializer(node)
    if (initializer && !seen.has(initializer)) {
      seen.add(initializer)
      inside(initializer)
    }
  } else if (
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    !schemaNames.has(node.expression.text)
  ) {
    // A member of a row built in the repository.
    inside(node.expression)
  } else if (ts.isConditionalExpression(node)) {
    inside(node.whenTrue)
    inside(node.whenFalse)
  } else if (ts.isBinaryExpression(node)) {
    // An optional parameter falling back to another, or to nothing.
    if (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
      inside(node.left)
      inside(node.right)
    } else refuse('arithmetic')
  } else if (ts.isTaggedTemplateExpression(node)) {
    const value = sqlTokens(sqlTemplateText(node.template, schemaNames))
    if (!storageShape(value, { column, cleared, statement: value })) refuse('sql')
  } else if (isLiteralNode(node)) refuse('literal')
  else if (ts.isNewExpression(node)) refuse('new value')
  return found
}

/** A failure for each value a repository writes that is no parameter and no named storage shape. */
// TODO(#908): misses a decided value in a bound-value array, a step from another row, and some loose shapes.
function writtenValueFailures(tree, fail) {
  for (const [file, parsed] of tree.parsed) {
    if (!isRepository(file)) continue
    // The names a file imports from a schema file are its tables; their properties are columns.
    const schemaNames = new Set(
      [...parsed.bindings]
        .filter(([, binding]) => /(^|\/)schema\.ts$/.test(binding.specifier))
        .map(([local]) => local),
    )
    const report = (node, values) => {
      for (const value of values)
        fail('written-value', {
          file,
          line: lineOf(parsed.source, node.getStart()),
          message: `writes ${value}, which is no parameter and no storage shape the guidelines name; the service passes it`,
        })
    }
    const visit = (node) => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const method = node.expression.name.text
        const [first] = node.arguments
        if ((method === 'values' || method === 'set') && first)
          report(first, drizzleWrittenValues(first, schemaNames))
        const options =
          method === 'onConflictDoUpdate' && first && ts.isIdentifier(first)
            ? localInitializer(first)
            : first
        if (method === 'onConflictDoUpdate' && options && ts.isObjectLiteralExpression(options)) {
          const set = options.properties.find(
            (property) => ts.isPropertyAssignment(property) && property.name.getText() === 'set',
          )
          if (set) report(set, drizzleWrittenValues(set.initializer, schemaNames))
        }
      }
      const tagged = ts.isTaggedTemplateExpression(node)
      const literal =
        !tagged &&
        (ts.isStringLiteral(node) ||
          ts.isNoSubstitutionTemplateLiteral(node) ||
          ts.isTemplateExpression(node)) &&
        !ts.isTaggedTemplateExpression(node.parent)
      if (literal || (tagged && node.tag.getText() === 'sql')) {
        const template = tagged ? node.template : node
        // A tagged template binds its interpolations; a plain one splices SQL text.
        const text = tagged
          ? sqlTemplateText(template, schemaNames)
          : ts.isTemplateExpression(template)
            ? template.head.text +
              template.templateSpans.map((span) => `\${}${span.literal.text}`).join('')
            : template.text
        if (/\b(?:update|insert\s+into)\b/i.test(text)) report(node, rawWrittenValues(text))
      }
      ts.forEachChild(node, visit)
    }
    visit(parsed.source)
  }
}

function describe(unit, message) {
  return {
    file: unit.file,
    line: unit.line,
    table: unit.relations.join(', '),
    owner: unit.owners.join(', '),
    access: unit.access,
    fingerprint: unit.fingerprint,
    message,
  }
}

/** A statement as an entry, in the map's key order. */
function statementEntry(unit, count) {
  const entry = {
    file: unit.file,
    fingerprint: unit.fingerprint,
    count,
    access: unit.access,
    reads: [...unit.reads].sort(),
    writes: [...unit.writes].sort(),
  }
  if (unit.joined) entry.joined = true
  if (unit.foreignConstants.length > 0) entry.constants = unit.foreignConstants
  return entry
}

/** Every statement the check finds with no entry covering it, grouped as entries. */
function unlistedEntries(input) {
  const { unlisted } = analyse(input)
  const groups = new Map()
  for (const unit of unlisted) {
    const unitKey = `${unit.file}\0${unit.fingerprint}`
    if (!groups.has(unitKey)) groups.set(unitKey, [])
    groups.get(unitKey).push(unit)
  }
  return [...groups.values()]
    .map((units) => statementEntry(units[0], units.length))
    .sort((a, b) => a.file.localeCompare(b.file) || a.fingerprint.localeCompare(b.fingerprint))
}

/** The fragment edges the code has today, in the map's shape. */
function generateFragments(input) {
  const { tree } = analyse(input)
  const producers = new Map()
  for (const edge of tree.edges) {
    const producerKey = `${edge.producer.owner}\0${edge.producer.fingerprint}`
    if (!producers.has(producerKey)) {
      producers.set(producerKey, {
        producer: {
          owner: edge.producer.owner,
          file: edge.producer.file,
          name: edge.producer.name,
          fingerprint: edge.producer.fingerprint,
        },
        constants: edge.producer.constants,
        consumers: new Map(),
      })
    }
    const consumers = producers.get(producerKey).consumers
    const consumerKey = `${edge.consumer.fingerprint}\0${edge.consumer.file}`
    if (!consumers.has(consumerKey)) {
      consumers.set(consumerKey, {
        file: edge.consumer.file,
        function: edge.consumer.function,
        fingerprint: edge.consumer.fingerprint,
        count: 0,
      })
    }
    consumers.get(consumerKey).count += 1
  }
  return [...producers.values()]
    .map((entry) => ({
      ...entry,
      consumers: [...entry.consumers.values()].sort(
        (a, b) => a.file.localeCompare(b.file) || a.fingerprint.localeCompare(b.fingerprint),
      ),
    }))
    .sort(
      (a, b) =>
        a.producer.file.localeCompare(b.producer.file) ||
        a.producer.name.localeCompare(b.producer.name),
    )
}

/** The functions entries for every stored function the application calls. */
function generateFunctions(input) {
  const { tree } = analyse(input)
  const names = new Set()
  for (const unit of tree.units) unit.calls.forEach((name) => names.add(name))
  return Object.fromEntries([...names].sort().map((name) => [name, tree.functionAccess.get(name)]))
}

// ---------------------------------------------------------------------------------------------
// Files on disk

function listFiles(dir, relative = '') {
  const found = []
  for (const entry of fs.readdirSync(path.join(dir, relative), { withFileTypes: true })) {
    const child = relative ? `${relative}/${entry.name}` : entry.name
    if (entry.isDirectory()) found.push(...listFiles(dir, child))
    else found.push(child)
  }
  return found
}

/** Reads the intake server's non-test source files, migrations and map. */
function loadTree(intakeRoot) {
  const files = new Map()
  for (const file of listFiles(path.join(intakeRoot, 'src'))) {
    if (!file.endsWith('.ts') || file.endsWith('.test.ts') || file.endsWith('.d.ts')) continue
    files.set(`src/${file}`, fs.readFileSync(path.join(intakeRoot, 'src', file), 'utf8'))
  }
  const migrations = new Map()
  for (const name of fs.readdirSync(path.join(intakeRoot, 'migrations'))) {
    if (MIGRATION_FILE.test(name))
      migrations.set(name, fs.readFileSync(path.join(intakeRoot, 'migrations', name), 'utf8'))
  }
  const map = JSON.parse(fs.readFileSync(path.join(intakeRoot, MAP_FILE), 'utf8'))
  return { files, migrations, map }
}

function formatFailure(failure) {
  const where = failure.file
    ? `${failure.file}${failure.line ? `:${failure.line}` : ''}`
    : 'table-ownership.json'
  const details = [
    failure.table && `table ${failure.table}`,
    failure.owner && `owner ${failure.owner}`,
    failure.access && `access ${failure.access}`,
  ].filter(Boolean)
  return `${where}: ${failure.message}${details.length > 0 ? ` (${details.join('; ')})` : ''} [${failure.kind}]`
}

module.exports = {
  MAP_FILE,
  analyse,
  formatFailure,
  generateFragments,
  generateFunctions,
  unlistedEntries,
  loadTree,
  sqlAccess,
  splitCommands,
}

// ---------------------------------------------------------------------------------------------
// Command line

const USAGE = `Usage: node tooling/data-layer/ownership.cjs <command>

  check              list every ownership failure; exits 1 if there is any
  generate           rewrite the map's functions and fragments from the code
  report <module>    list the unlisted statements that name the module's tables or sit in its files`

async function writeMap(intakeRoot, map) {
  const prettier = require('prettier')
  const file = path.join(intakeRoot, MAP_FILE)
  const options = (await prettier.resolveConfig(file)) ?? {}
  fs.writeFileSync(file, await prettier.format(JSON.stringify(map), { ...options, filepath: file }))
}

async function main(argv) {
  const intakeRoot = path.join(__dirname, '..', '..', 'intake-server')
  const [command, module] = argv
  const input = loadTree(intakeRoot)
  if (command === 'check') {
    const { failures } = analyse(input)
    failures.forEach((failure) => console.log(formatFailure(failure)))
    console.log(`${failures.length} failure(s)`)
    return failures.length === 0 ? 0 : 1
  }
  if (command === 'generate') {
    const map = { ...input.map }
    map.functions = generateFunctions({ ...input, map })
    map.fragments = generateFragments({ ...input, map })
    await writeMap(intakeRoot, map)
    const { failures } = analyse({ ...input, map })
    failures.forEach((failure) => console.log(formatFailure(failure)))
    console.log(
      `wrote ${MAP_FILE}: ${Object.keys(map.functions).length} functions, ${map.fragments.length} fragment producers; ${failures.length} failure(s) remain`,
    )
    return failures.length === 0 ? 0 : 1
  }
  if (command === 'report' && module) {
    const { tree } = analyse(input)
    const owner = (relation) => tree.owner.get(relation)
    for (const entry of unlistedEntries(input)) {
      const tables = [...entry.reads, ...entry.writes]
      if (
        tree.moduleOf(entry.file) === module ||
        tables.some((relation) => owner(relation) === module)
      ) {
        console.log(
          `${entry.file} ${entry.fingerprint} x${entry.count} ${entry.access}${entry.joined ? ' joined' : ''}: ${tables.join(', ')}`,
        )
      }
    }
    return 0
  }
  console.error(USAGE)
  return 2
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code
    },
    (error) => {
      console.error(error)
      process.exitCode = 1
    },
  )
}
