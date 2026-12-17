'use strict'

// The lines of code a change wrote: added since the comparison commit, and not moved. See
// TESTING.md, "What a change ships".

const { readFileSync } = require('node:fs')
const { join } = require('node:path')

const ts = require('typescript')

const { parse } = require('./classify.cjs')
const { changedRuns, existedAt, fileAt } = require('./comparison.cjs')
const { moveMatcher } = require('./moved.cjs')

const SOURCE = /\.tsx?$/

/** The 0-based lines of a file that hold code other than imports and re-exports of names. */
function writtenCodeLines(text, fileName) {
  const source = parse(text, fileName)
  // Lines as Git counts them: the parser also breaks a line at U+2028 and U+2029.
  const starts = [0]
  for (let index = text.indexOf('\n'); index !== -1; index = text.indexOf('\n', index + 1)) {
    starts.push(index + 1)
  }
  const lineOf = (position) => {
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
  const code = new Set()

  // Tokens come from the parsed tree, so text inside a regular expression or a template is never
  // read as a comment.
  function visit(node) {
    if (ts.isJSDoc(node)) {
      return
    }
    if (node.getChildCount(source) > 0) {
      node.getChildren(source).forEach(visit)
      return
    }
    if (node.getText(source).trim() === '') {
      return
    }
    for (let line = lineOf(node.getStart(source)); line <= lineOf(node.getEnd()); line += 1) {
      code.add(line)
    }
  }

  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) {
      visit(statement)
    }
  }
  return code
}

/**
 * The lines of code a change wrote in the TypeScript files under the given paths, by file: the
 * 1-based `lines` of the working tree that were added and are not part of a move, and whether the
 * file `isNew`.
 *
 * Only code is compared, on both sides: imports, re-exports of names, comments and blank lines are
 * neither written nor moved, so code a change takes out of a comment is written. A run of added
 * lines is a move when the change also removed the same run of code, anywhere in those paths,
 * compared with indentation stripped and with at least three lines. A removed line is matched
 * once, so copied code is written code. A file Git pairs with a deleted one is a rename: only the
 * pair's edits are read, so a rename with no edit writes nothing, whatever its length. Files are
 * read in path order, so which copy of a moved run counts as the move does not depend on the
 * diff's order.
 */
function writtenLines(root, commit, paths) {
  const changes = [...changedRuns(root, commit, paths, { renames: true })]
    .filter(([file]) => SOURCE.test(file))
    .sort(([left], [right]) => (left < right ? -1 : 1))
  const removed = []
  const addedCode = new Map()
  for (const [file, runs] of changes) {
    if (runs.removed.length > 0) {
      const code = writtenCodeLines(fileAt(root, commit, file) ?? '', file)
      for (const run of runs.removed) {
        removed.push(run.filter(({ line }) => code.has(line)).map(({ text }) => text))
      }
    }
    if (runs.added.length > 0) {
      const code = writtenCodeLines(readFileSync(join(root, file), 'utf8'), file)
      const kept = runs.added.map((run) => run.filter(({ line }) => code.has(line - 1)))
      addedCode.set(file, kept)
    }
  }
  const matcher = moveMatcher(removed.filter((run) => run.length > 0))
  const written = new Map()
  for (const [file, runs] of addedCode) {
    const lines = []
    for (const run of runs) {
      const moved = matcher.moved(run.map(({ text }) => text)).lines
      lines.push(...run.filter((_, index) => !moved[index]).map(({ line }) => line))
    }
    written.set(file, { lines, isNew: !existedAt(root, commit, file) })
  }
  return written
}

module.exports = { writtenCodeLines, writtenLines }
