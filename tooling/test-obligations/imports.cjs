'use strict'

// The run-time imports of a TypeScript file, and whether one file reaches another through the
// files of its package.

const { existsSync, readFileSync, statSync } = require('node:fs')
const { basename, dirname, join, normalize } = require('node:path')

const ts = require('typescript')

const { PACKAGES } = require('./inventory.cjs')

function isTypeOnlyImport(clause) {
  if (!clause) {
    return false
  }
  if (clause.isTypeOnly) {
    return true
  }
  const bindings = clause.namedBindings
  return (
    clause.name === undefined &&
    bindings !== undefined &&
    ts.isNamedImports(bindings) &&
    bindings.elements.length > 0 &&
    bindings.elements.every((element) => element.isTypeOnly)
  )
}

function isTypeOnlyExport(declaration) {
  const { exportClause } = declaration
  return (
    declaration.isTypeOnly ||
    (exportClause !== undefined &&
      ts.isNamedExports(exportClause) &&
      exportClause.elements.length > 0 &&
      exportClause.elements.every((element) => element.isTypeOnly))
  )
}

function literalArgument(call) {
  const [argument] = call.arguments
  return call.arguments.length === 1 && ts.isStringLiteralLike(argument) ? argument.text : null
}

/**
 * The module specifiers a file loads at run time, in source order: imports and re-exports that are
 * not of types only, and `import()` and `require()` of a literal.
 */
function runtimeImports(text, fileName) {
  const kind = /\.[cm]?tsx$/.test(fileName) ? ts.ScriptKind.TSX : undefined
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false, kind)
  const found = []

  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      if (!isTypeOnlyImport(node.importClause)) {
        found.push(node.moduleSpecifier.text)
      }
      return
    }
    if (ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && !isTypeOnlyExport(node)) {
        found.push(node.moduleSpecifier.text)
      }
      return
    }
    if (ts.isCallExpression(node)) {
      const isImport = node.expression.kind === ts.SyntaxKind.ImportKeyword
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require'
      const literal = isImport || isRequire ? literalArgument(node) : null
      if (literal !== null) {
        found.push(literal)
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(source)
  return found
}

const EXTENSIONS = [
  '',
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.mjs',
  '.cjs',
  '/index.ts',
  '/index.tsx',
]

function isFile(path) {
  return existsSync(path) && statSync(path).isFile()
}

/**
 * The package-relative file a specifier names, or null when it names another package, a file
 * outside this one, or nothing that exists.
 */
function resolveImport(packageDirectory, aliases, fromFile, specifier) {
  let base = null
  for (const [prefix, target] of Object.entries(aliases)) {
    if (specifier.startsWith(prefix)) {
      base = `${target}${specifier.slice(prefix.length)}`
    }
  }
  if (base === null && specifier.startsWith('.')) {
    base = normalize(join(dirname(fromFile), specifier))
      .split('\\')
      .join('/')
  }
  if (base === null || base.startsWith('..')) {
    return null
  }
  for (const extension of EXTENSIONS) {
    if (isFile(join(packageDirectory, `${base}${extension}`))) {
      return `${base}${extension}`
    }
  }
  return null
}

/**
 * Reads a package's import graph on demand. `reaches(from, target)` says whether `from` loads
 * `target` at run time, directly or through other files of the package.
 */
function importGraph(root, name) {
  const { directory, aliases } = PACKAGES[name]
  const packageDirectory = join(root, directory)
  const edges = new Map()

  function importsOf(file) {
    if (!edges.has(file)) {
      const readable = /\.[cm]?[jt]sx?$/.test(file)
      const text = readable ? readFileSync(join(packageDirectory, file), 'utf8') : ''
      const resolved = runtimeImports(text, file)
        .map((specifier) => resolveImport(packageDirectory, aliases, file, specifier))
        .filter((target) => target !== null)
      edges.set(file, [...new Set(resolved)])
    }
    return edges.get(file)
  }

  function reaches(from, target) {
    const seen = new Set([from])
    const queue = [from]
    while (queue.length > 0) {
      for (const next of importsOf(queue.pop())) {
        if (next === target) {
          return true
        }
        if (!seen.has(next)) {
          seen.add(next)
          queue.push(next)
        }
      }
    }
    return false
  }

  /** Every file of the package that `from` loads at run time, directly or through others. */
  function closure(from) {
    const seen = new Set([from])
    const queue = [from]
    while (queue.length > 0) {
      for (const next of importsOf(queue.pop())) {
        if (!seen.has(next)) {
          seen.add(next)
          queue.push(next)
        }
      }
    }
    seen.delete(from)
    return seen
  }

  return { closure, importsOf, reaches }
}

/**
 * The text of every string literal and template without substitutions in a file, other than the
 * module a statement or a call imports: an import loads a file, and does not start it.
 */
function stringLiterals(text, fileName) {
  const kind = /\.[cm]?tsx$/.test(fileName) ? ts.ScriptKind.TSX : undefined
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind)
  const found = []

  function isModuleSpecifier(node) {
    const parent = node.parent
    if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) {
      return parent.moduleSpecifier === node
    }
    // `typeof import('./x.ts')` and `import x = require('./x.ts')`.
    const isTypeImport = ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent)
    if (isTypeImport || ts.isExternalModuleReference(parent)) {
      return true
    }
    if (ts.isParenthesizedExpression(parent)) {
      return isModuleSpecifier(parent)
    }
    if (!ts.isCallExpression(parent) || parent.arguments[0] !== node) {
      return false
    }
    const callee = parent.expression
    const isRequire = ts.isIdentifier(callee) && callee.text === 'require'
    return callee.kind === ts.SyntaxKind.ImportKeyword || isRequire
  }

  function visit(node) {
    if (ts.isStringLiteralLike(node) && !isModuleSpecifier(node)) {
      found.push(node.text)
    }
    ts.forEachChild(node, visit)
  }

  visit(source)
  return found
}

/**
 * Whether a string in `fromFile` names the package-relative `target` as a path: relative to the
 * file that holds the string, as `new URL('./worker-main.ts', import.meta.url)` does, or
 * relative to the package.
 */
function namesPath(fromFile, literal, target) {
  if (!literal.endsWith(basename(target))) {
    return false
  }
  const slashed = (path) => normalize(path).split('\\').join('/')
  return slashed(join(dirname(fromFile), literal)) === target || slashed(literal) === target
}

module.exports = { importGraph, namesPath, resolveImport, runtimeImports, stringLiterals }
