'use strict'

// The lines of code a change wrote: added since the comparison commit, and not moved. See
// TESTING.md, "What a change ships".

const { readFileSync } = require('node:fs')
const { join } = require('node:path')

const ts = require('typescript')

const { parse } = require('./classify.cjs')
const { changedFiles, fileAt, textRuns } = require('./comparison.cjs')
const { moveMatcher } = require('./moved.cjs')

const SOURCE = /\.tsx?$/

/**
 * A file's code, line by line: each line's tokens with one space wherever something separated
 * them, after the line's indentation. A line with no code is empty. Comments, imports and
 * re-exports of names are not code, so an edit to a comment changes nothing here.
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
    if (ts.isJSDoc(node)) {
      return
    }
    if (node.getChildCount(source) > 0) {
      node.getChildren(source).forEach(visit)
      return
    }
    const start = node.getStart(source)
    const end = node.getEnd()
    if (text.slice(start, end).trim() === '') {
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
    const ordered = pieces[index].sort((left, right) => left.from - right.from)
    let view = /^\s*/.exec(line)[0]
    ordered.forEach(({ from, to }, position) => {
      const touches = position > 0 && ordered[position - 1].to === from
      const separator = position === 0 || touches ? '' : ' '
      view += `${separator}${text.slice(from, to).trimStart()}`
    })
    return view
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

const isTest = (file) => /\.test\.tsx?$/.test(file)

/**
 * The lines of code a change wrote in the TypeScript files under the given paths, by file: the
 * 1-based `lines` of the working tree that were added and are not part of a move, and whether the
 * file `isNew`.
 *
 * The code is compared, not the text: each file's lines of code at the commit against its lines
 * of code now. So imports, re-exports of names, comments and blank lines are neither written nor
 * moved, an edit to a comment writes nothing, and code taken out of a comment is written.
 *
 * A run of added lines is a move when the change also removed the same run of code, anywhere in
 * those paths, compared with indentation stripped and with at least three lines. A removed line
 * is matched once, so copied code is written code. Files are read in path order, so which copy of
 * a moved run counts as the move does not depend on the diff's order.
 *
 * A file Git pairs with a deleted one is that file renamed: it is compared with it, so a rename
 * with no edit writes nothing, and it is not new unless what it replaces was a test file.
 */
function writtenLines(root, commit, paths) {
  const changes = changedFiles(root, commit, paths)
    .map(({ file, old }) => ({
      file: file !== null && SOURCE.test(file) ? file : null,
      old: old !== null && SOURCE.test(old) ? old : null,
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
      const isNew = old === null || (isTest(old) && !isTest(file))
      added.push({ file, isNew, runs: runs.added, numbers: now.numbers })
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

module.exports = { writtenCodeLines, writtenLines }
