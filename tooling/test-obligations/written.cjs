'use strict'

// The lines of code a change wrote: added since the comparison commit, and not moved. See
// TESTING.md, "What a change ships".

const { lstatSync, readFileSync } = require('node:fs')
const { join } = require('node:path')

const ts = require('typescript')

const { parse } = require('./classify.cjs')
const { changedFiles, fileAt, textRuns } = require('./comparison.cjs')
const { isInventoryFile, packageOf } = require('./inventory.cjs')
const { moveMatcher } = require('./moved.cjs')

/**
 * A file's code, line by line: each line's tokens with one space between them, after the line's
 * indentation. A line with no code is empty. Comments, imports and re-exports of names are not
 * code, and neither is spacing between tokens, so an edit to a comment changes nothing here.
 */
function codeView(text, fileName) {
  const source = parse(text, fileName)
  // Lines as Git counts them: the parser also breaks a line at U+2028 and U+2029.
  const lines = text.split('\n')
  const starts = [0]
  for (const line of lines.slice(0, -1)) {
    starts.push(starts.at(-1) + line.length + 1)
  }
  const pieces = lines.map(() => [])

  function lineOf(position) {
    let low = 0
    let high = starts.length - 1
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if (starts[middle] <= position) {
        low = middle
      } else {
        high = middle - 1
      }
    }
    return low
  }

  // Tokens come from the parsed tree, so text inside a regular expression or a template is never
  // read as a comment.
  function visit(node) {
    // `{/* a comment */}` among JSX children holds no code.
    const isCommentHolder = ts.isJsxExpression(node) && node.expression === undefined
    if (ts.isJSDoc(node) || isCommentHolder) {
      return
    }
    if (node.getChildCount(source) > 0) {
      node.getChildren(source).forEach(visit)
      return
    }
    // JSX text has no trivia: its leading space is its own.
    const isJsxText = node.kind === ts.SyntaxKind.JsxText
    const start = isJsxText ? node.pos : node.getStart(source)
    const end = node.getEnd()
    // Space between JSX children on one line is rendered, so it is code.
    const token = text.slice(start, end)
    const isRenderedSpace = isJsxText && !token.includes('\n')
    if (token === '' || (token.trim() === '' && !isRenderedSpace)) {
      return
    }
    for (let line = lineOf(start); line <= lineOf(end - 1); line += 1) {
      const from = Math.max(start, starts[line])
      const to = Math.min(end, starts[line] + lines[line].length)
      pieces[line].push({ from, to })
    }
  }

  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) {
      visit(statement)
    }
  }
  return lines.map((line, index) => {
    if (pieces[index].length === 0) {
      return ''
    }
    // A token's own spaces are kept: they are JSX text or part of a template.
    const tokens = pieces[index]
      .sort((left, right) => left.from - right.from)
      .map(({ from, to }, position) => {
        const piece = text.slice(from, to)
        return position === 0 ? piece.trimStart() : piece
      })
      .filter((token) => token !== '')
    // A blank row inside a template is part of its value.
    return tokens.length === 0 ? ' ' : `${/^\s*/.exec(line)[0]}${tokens.join(' ')}`
  })
}

/** The 0-based lines of a file that hold code other than imports and re-exports of names. */
function writtenCodeLines(text, fileName) {
  const code = new Set()
  codeView(text, fileName).forEach((line, index) => {
    if (line !== '') {
      code.add(index)
    }
  })
  return code
}

/** A text's lines of code alone, with the 1-based line of the file each came from. */
function compactCode(text, fileName) {
  const numbers = []
  const kept = []
  codeView(text, fileName).forEach((line, index) => {
    if (line !== '') {
      kept.push(line)
      numbers.push(index + 1)
    }
  })
  return { text: kept.map((line) => `${line}\n`).join(''), numbers }
}

/** Whether a repository-relative path is a source file of a package, as the checker lists them. */
function isSource(path) {
  const owner = packageOf(path)
  return owner !== null && isInventoryFile(owner.name, owner.file)
}

/**
 * The lines of code a change wrote in the packages' source files under the given paths, by file:
 * the 1-based `lines` of the working tree that were added and are not part of a move, and whether
 * the file `isNew`.
 *
 * The code is compared, not the text: each file's lines of code at the commit against its lines
 * of code now. So imports, re-exports of names, comments and blank lines are neither written nor
 * moved, an edit to a comment writes nothing, and code taken out of a comment is written.
 *
 * A run of added lines is a move when the change also removed the same run of code from a source
 * file under those paths, compared with indentation stripped and with at least three lines. A
 * removed line is matched once, so copied code is written code. Files are read in path order, so
 * which copy of a moved run counts as the move does not depend on the diff's order.
 *
 * A file Git pairs with a deleted source file is that file renamed: it is compared with it, so a
 * rename with no edit writes nothing. Code that comes out of a test or a support file is written,
 * and a file made from one is new.
 */
function writtenLines(root, commit, paths) {
  const changes = changedFiles(root, commit, paths)
    .map(({ file, old }) => ({
      file: file !== null && isSource(file) && isRegularFile(root, file) ? file : null,
      old: old !== null && isSource(old) ? old : null,
    }))
    .filter(({ file, old }) => file !== null || old !== null)
    .sort((left, right) => ((left.file ?? left.old) < (right.file ?? right.old) ? -1 : 1))
  const removed = []
  const added = []
  for (const { file, old } of changes) {
    const before = old === null ? null : compactCode(fileAt(root, commit, old) ?? '', old)
    const now = file === null ? null : compactCode(readFileSync(join(root, file), 'utf8'), file)
    const runs = textRuns(before?.text ?? '', now?.text ?? '')
    removed.push(...runs.removed.map((run) => run.map(({ text }) => text)))
    if (file !== null) {
      added.push({ file, isNew: old === null, runs: runs.added, numbers: now.numbers })
    }
  }
  const matcher = moveMatcher(removed)
  const written = new Map()
  for (const { file, isNew, runs, numbers } of added) {
    const lines = []
    for (const run of runs) {
      const moved = matcher.moved(run.map(({ text }) => text)).lines
      const kept = run.filter((_, index) => !moved[index])
      lines.push(...kept.map(({ line }) => numbers[line - 1]))
    }
    if (runs.length > 0) {
      written.set(file, { lines, isNew })
    }
  }
  return written
}

const isRegularFile = (root, file) => lstatSync(join(root, file)).isFile()

module.exports = { codeView, writtenCodeLines, writtenLines }
