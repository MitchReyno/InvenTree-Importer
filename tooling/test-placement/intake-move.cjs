'use strict'

// One-off for `intake-tests-by-subject`: applies the reviewed table. Run from the repository root
// on a clean branch: `node tooling/test-placement/intake-move.cjs`. Deleted with the table.

const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

const TABLE = 'tooling/test-placement/intake-subjects.json'
const REGISTER = 'intake-server/tests/placement.json'
const RULES = 'tooling/test-placement/intake-rules.cjs'
// The change's own plan quotes old paths as evidence of the layout it replaces.
const OWN_PLAN = 'openspec/changes/intake-tests-by-subject/'
const TEST_PATH = /^(?:src|tests)\/[\w./-]+\.test\.ts$/
// A test path in any tracked file, with the package directory when it is written.
const WRITTEN_PATH = /(?:([\w-]+)\/)?((?:src|tests)\/[\w./-]+?\.test\.ts)/g
// Guides that name a test by its file name alone.
const NAMES_TESTS_BARE = /^(?:intake-server|tooling\/deployment)\/.*\.md$/

/** A moved file's code with its relative imports and self-relative paths recomputed. */
function rewrite(code, { from, to, mounted }, warnings) {
  const source = ts.createSourceFile(from, code, ts.ScriptTarget.Latest, true)
  const edits = []

  function relocate(node, isImport = false) {
    if (!node || !(ts.isStringLiteralLike(node) || ts.isTemplateExpression(node))) {
      return false
    }
    const literal = ts.isTemplateExpression(node) ? node.head : node
    const prefix = literal.text
    if (isImport && !prefix.startsWith('.')) {
      return true
    }
    if (!prefix || (literal !== node && !prefix.endsWith('/'))) {
      return false
    }
    const target = path.join(path.dirname(from), prefix)
    let value = path.relative(path.dirname(to), target) || '.'
    if (!value.startsWith('.')) {
      value = './' + value
    }
    // The package's import rule: `./` for the same folder or below, an alias for anything else.
    if (isImport && !mounted && /^tests\/(support|fixtures)\//.test(target)) {
      value = '#test/' + target.slice(6)
    } else if (isImport && !mounted && value.startsWith('..') && target.startsWith('src/')) {
      value = '#/' + target.slice(4)
    }
    if (prefix.endsWith('/') && !value.endsWith('/')) {
      value += '/'
    }
    const start = literal.getStart(source) + 1
    edits.push({ start, end: start + prefix.length, value })
    return true
  }

  function visit(node) {
    const parent = node.parent
    if (ts.isImportDeclaration(node)) {
      relocate(node.moduleSpecifier, true)
    }
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      !relocate(node.arguments[0], true)
    ) {
      warnings.push(from + ' ' + node.getText())
    }
    const metaProperty = ts.isPropertyAccessExpression(node) && ts.isMetaProperty(node.expression)
    if (metaProperty || (ts.isIdentifier(node) && node.text === '__dirname')) {
      const name = node.getText()
      if (name === 'import.meta.url') {
        const relocated =
          ts.isNewExpression(parent) &&
          parent.expression.getText() === 'URL' &&
          parent.arguments[1] === node &&
          relocate(parent.arguments[0])
        const requires =
          ts.isCallExpression(parent) && parent.expression.getText() === 'createRequire'
        if (relocated || requires) {
          return
        }
      } else if (name === '__dirname' || name === 'import.meta.dirname') {
        const relocated =
          ts.isCallExpression(parent) &&
          /(^|\.)(join|resolve)$/.test(parent.expression.getText()) &&
          parent.arguments[0] === node &&
          relocate(parent.arguments[1])
        if (relocated) {
          return
        }
      } else {
        return
      }
      warnings.push(from + ' ' + parent.getText())
    }
    ts.forEachChild(node, visit)
  }

  visit(source)
  let rewritten = code
  for (const { start, end, value } of edits.sort((a, b) => b.start - a.start)) {
    rewritten = rewritten.slice(0, start) + value + rewritten.slice(end)
  }
  return rewritten
}

/** The register entry of a row that stays under `tests/`. */
function registerEntry(row) {
  return { file: row.to, ...row.register, why: row.why }
}

/** Old file names that no file keeps, each mapped to its one new name. */
function retiredNames(moving, rows) {
  const kept = new Set(rows.map((row) => path.basename(row.to)))
  const renamed = new Map()
  for (const row of moving) {
    const old = path.basename(row.from)
    if (!kept.has(old)) {
      renamed.set(old, renamed.has(old) ? null : path.basename(row.to))
    }
  }
  return renamed
}

/**
 * Applies the table under `root`: renames each file whose path changes, rewrites every tracked
 * reference to it, writes the register and turns the subject placement rules on. Returns the
 * expressions a person must fix by hand.
 */
function move(root, rows) {
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  const location = (file) => path.join(root, 'intake-server', file)
  if (new Set(rows.map((row) => row.from)).size !== rows.length) {
    throw Error('Duplicate source in move table')
  }
  if (new Set(rows.map((row) => row.to)).size !== rows.length) {
    throw Error('Duplicate destination in move table')
  }
  for (const row of rows) {
    const valid = [row.from, row.to].every(
      (file) => TEST_PATH.test(file) && path.posix.normalize(file) === file,
    )
    if (!valid) {
      throw Error('Invalid test path in move table: ' + row.from)
    }
    if (row.register?.reason === 'vm-mounted' && row.from !== row.to) {
      throw Error('A mounted file cannot move: ' + row.from)
    }
  }
  const moving = rows.filter((row) => row.from !== row.to)
  const warnings = []
  // A destination may be a path another row moves out of.
  const vacated = new Set(moving.map((row) => row.from))
  const prepared = moving.map((row) => {
    if (fs.existsSync(location(row.to)) && !vacated.has(row.to)) {
      throw Error('Destination exists: ' + row.to)
    }
    const text = fs.readFileSync(location(row.from), 'utf8')
    return { ...row, code: rewrite(text, row, warnings) }
  })
  // Two steps, so a file can take the path another one leaves.
  for (const { from } of prepared) {
    git('mv', 'intake-server/' + from, 'intake-server/' + from + '.moving')
  }
  for (const { from, to, code } of prepared) {
    fs.mkdirSync(path.dirname(location(to)), { recursive: true })
    git('mv', 'intake-server/' + from + '.moving', 'intake-server/' + to)
    fs.writeFileSync(location(to), code)
  }

  const replacements = new Map(moving.map((row) => [row.from, row.to]))
  const renamed = retiredNames(moving, rows)
  for (const file of git('ls-files', '-z').split('\0')) {
    const skipped =
      !file ||
      file.startsWith('openspec/changes/archive/') ||
      file === TABLE ||
      file.startsWith(OWN_PLAN) ||
      !fs.existsSync(path.join(root, file)) ||
      !fs.lstatSync(path.join(root, file)).isFile()
    if (skipped) {
      continue
    }
    const bytes = fs.readFileSync(path.join(root, file))
    if (bytes.includes(0) || !bytes.includes('.test.ts')) {
      continue
    }
    const text = bytes.toString()
    let next = text.replace(WRITTEN_PATH, (match, pkg, written) => {
      const replacement = replacements.get(written)
      const intake = pkg === undefined || pkg === 'intake-server'
      return replacement && intake ? (pkg ? pkg + '/' : '') + replacement : match
    })
    if (NAMES_TESTS_BARE.test(file)) {
      next = next.replace(/(?<![\w./-])[\w.-]+\.test\.ts/g, (name) => renamed.get(name) ?? name)
    }
    if (next !== text) {
      fs.writeFileSync(path.join(root, file), next)
    }
  }

  const entries = rows.filter((row) => row.to.startsWith('tests/')).map(registerEntry)
  fs.writeFileSync(path.join(root, REGISTER), JSON.stringify(entries, null, 2) + '\n')
  const rules = fs.readFileSync(path.join(root, RULES), 'utf8')
  const switched = rules.replace('subjectPlacement: false', 'subjectPlacement: true')
  if (switched === rules) {
    throw Error('The subject placement rules are already on')
  }
  fs.writeFileSync(path.join(root, RULES), switched)
  return warnings
}

module.exports = { OWN_PLAN, TABLE, move, registerEntry, rewrite }

if (require.main === module) {
  const root = process.cwd()
  const rows = JSON.parse(fs.readFileSync(path.join(root, TABLE), 'utf8'))
  const warnings = move(root, rows)
  for (const warning of warnings) {
    console.error('Check manually:', warning)
  }
  if (warnings.length > 0) {
    process.exitCode = 1
  }
}
