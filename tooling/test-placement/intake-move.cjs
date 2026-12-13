// One-off migration. Run from the repository root on a clean branch.
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

function rewrite(code, { from, to, smoke }, warnings) {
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
    if (isImport && !smoke && /^tests\/(support|fixtures)\//.test(target)) {
      value = '#test/' + target.slice(6)
    }
    if (prefix.endsWith('/')) {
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
    if (
      (ts.isPropertyAccessExpression(node) && ts.isMetaProperty(node.expression)) ||
      (ts.isIdentifier(node) && node.text === '__dirname')
    ) {
      const name = node.getText()
      if (name === 'import.meta.url') {
        if (
          ts.isNewExpression(parent) &&
          parent.expression.getText() === 'URL' &&
          parent.arguments[1] === node &&
          relocate(parent.arguments[0])
        ) {
          return
        }
        if (ts.isCallExpression(parent) && parent.expression.getText() === 'createRequire') {
          return
        }
      } else if (name === '__dirname' || name === 'import.meta.dirname') {
        if (
          ts.isCallExpression(parent) &&
          /(^|\.)(join|resolve)$/.test(parent.expression.getText()) &&
          parent.arguments[0] === node &&
          relocate(parent.arguments[1])
        ) {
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
  for (const { start, end, value } of edits.sort((a, b) => b.start - a.start)) {
    code = code.slice(0, start) + value + code.slice(end)
  }
  return code
}

function switchScripts(manifest) {
  const fast = '!(*.integration|*.functional|*.functional.serial)'
  const patterns = {
    test: fast,
    'test:unit': '!(*.policy|*.integration|*.functional|*.functional.serial)',
    'test:policy': '*.policy',
    'test:pg': '*.integration',
    'test:process:parallel': '*.functional',
    'test:process:serial': '*.functional.serial',
  }
  for (const [name, pattern] of Object.entries(patterns)) {
    const script = manifest.scripts[name]
    if (!script) {
      continue
    }
    const globs = ['src', 'tests']
      .map((root) => " '" + root + '/**/' + pattern + ".test.ts'")
      .join('')
    const updated = script.replace(/( 'tests\/[^']+\.test\.ts')+$/, globs)
    if (updated === script) {
      throw Error('Unexpected selector in ' + name)
    }
    manifest.scripts[name] = updated
  }
  return JSON.stringify(manifest, null, 2) + '\n'
}

function move(root, rows) {
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  const location = (file) => path.join(root, 'intake-server', file)
  const targets = new Set()
  const warnings = []
  const replacements = new Map(rows.map((row) => [row.from, row.to]))
  if (replacements.size !== rows.length) {
    throw Error('Duplicate source in move table')
  }
  const prepared = rows.map((row) => {
    if (
      !/^tests\/.+\.test\.ts$/.test(row.from) ||
      !/^(src|tests)\/.+\.test\.ts$/.test(row.to) ||
      [row.from, row.to].some((file) => path.normalize(file) !== file)
    ) {
      throw Error('Invalid test path in move table')
    }
    if (targets.has(row.to) || fs.existsSync(location(row.to))) {
      throw Error('Duplicate destination ' + row.to)
    }
    targets.add(row.to)
    const text = fs.readFileSync(location(row.from), 'utf8')
    return { ...row, code: rewrite(text, row, warnings) }
  })
  const manifest = location('package.json')
  const scripts = switchScripts(JSON.parse(fs.readFileSync(manifest, 'utf8')))
  for (const { from, to, code } of prepared) {
    fs.mkdirSync(path.dirname(location(to)), { recursive: true })
    git('mv', 'intake-server/' + from, 'intake-server/' + to)
    fs.writeFileSync(location(to), code)
  }
  fs.writeFileSync(manifest, scripts)
  const oldPath =
    /tests\/(?:integration|unit|policy|functional|system)\/(?:local|pg|process|serial)\/[\w./-]+?\.test\.ts/g
  for (const file of git('ls-files', '-z').split('\0')) {
    if (
      !file ||
      file.startsWith('openspec/changes/archive/') ||
      file === 'tooling/test-placement/intake-classification.json' ||
      !fs.lstatSync(path.join(root, file)).isFile()
    ) {
      continue
    }
    const bytes = fs.readFileSync(path.join(root, file))
    if (bytes.includes(0) || !bytes.includes('tests/')) {
      continue
    }
    const text = bytes.toString()
    const next = text.replace(oldPath, (match) => replacements.get(match) ?? match)
    if (next !== text) {
      fs.writeFileSync(path.join(root, file), next)
    }
  }
  return warnings
}
if (require.main === module) {
  const warnings = move(process.cwd(), require('./intake-classification.json'))
  for (const warning of warnings) {
    console.error('Check manually:', warning)
  }
  if (warnings.length) {
    process.exitCode = 1
  }
}
module.exports = { move, rewrite }
