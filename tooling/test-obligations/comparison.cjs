'use strict'

// The commit a tree under test is compared with, and what changed since it. See TESTING.md, "What
// a change ships".

const { spawnSync } = require('node:child_process')
const { lstatSync, readFileSync } = require('node:fs')
const { join } = require('node:path')

// `first-parent` is CI's: a pull request job tests the merge commit, whose first parent is the
// base branch's tip, and a push to `main` compares with the tip before it.
const MODES = {
  'first-parent': { ref: 'HEAD^1', find: ['rev-parse', '--verify', '--quiet', 'HEAD^1^{commit}'] },
  'merge-base': { ref: 'origin/main', find: ['merge-base', 'HEAD', 'origin/main'] },
}

function git(root, args) {
  // Large enough for a diff of every listed file.
  return spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
}

/** The comparison `commit` for a mode, with the `ref` it was read from; null when unreadable. */
function comparisonCommit(root, mode) {
  const { ref, find } = MODES[mode]
  const found = git(root, find)
  const commit = found.status === 0 ? found.stdout.trim() : ''
  return { ref, commit: commit === '' ? null : commit, readable: commit !== '' }
}

/** A file's text at a commit, or null when the commit does not hold it. */
function fileAt(root, commit, path) {
  const shown = git(root, ['show', `${commit}:${path}`])
  return shown.status === 0 ? shown.stdout : null
}

function existedAt(root, commit, path) {
  return git(root, ['cat-file', '-e', `${commit}:${path}`]).status === 0
}

/**
 * What changed in the given paths since the commit, by file: the `removed` runs of consecutive
 * lines the working tree no longer has, and the `added` runs it has gained. A removed line
 * carries its 0-based line in the old file; an added line its 1-based line in the new one, as
 * coverage reports number them. A deleted file is one removed run, and a new file one added run,
 * tracked or not. With `renames`, a file Git pairs with a deleted one holds only the pair's edits:
 * its removed runs under the old path and its added runs under the new one.
 */
function changedRuns(root, commit, paths, { renames = false } = {}) {
  if (paths.length === 0) {
    return new Map()
  }
  const diff = git(root, [
    'diff',
    renames ? '--find-renames' : '--no-renames',
    '--no-color',
    // Whatever the developer's Git configuration says.
    '--src-prefix=a/',
    '--dst-prefix=b/',
    '--unified=0',
    '--inter-hunk-context=0',
    commit,
    '--',
    ...paths,
  ])
  if (diff.status !== 0) {
    throw new Error(`git diff against ${commit} failed: ${diff.stderr.trim()}`)
  }
  const byFile = new Map()
  const of = (file) => {
    if (!byFile.has(file)) {
      byFile.set(file, { removed: [], added: [] })
    }
    return byFile.get(file)
  }
  let removed = []
  let added = []
  let removedRun = null
  let addedRun = null
  let inHunk = false
  let oldLine = 0
  let newLine = 0
  for (const line of diff.stdout.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line)
    if (line.startsWith('diff --git ')) {
      inHunk = false
      removed = []
      added = []
    } else if (!inHunk && line.startsWith('--- a/')) {
      ;({ removed } = of(line.slice('--- a/'.length)))
    } else if (!inHunk && line.startsWith('+++ b/')) {
      ;({ added } = of(line.slice('+++ b/'.length)))
    } else if (hunk) {
      inHunk = true
      removedRun = null
      addedRun = null
      oldLine = Number(hunk[1]) - 1
      newLine = Number(hunk[2])
    } else if (inHunk && line.startsWith('-')) {
      if (removedRun === null) {
        removedRun = []
        removed.push(removedRun)
      }
      removedRun.push({ line: oldLine, text: line.slice(1) })
      oldLine += 1
    } else if (inHunk && line.startsWith('+')) {
      if (addedRun === null) {
        addedRun = []
        added.push(addedRun)
      }
      addedRun.push({ line: newLine, text: line.slice(1) })
      newLine += 1
    } else if (inHunk && line.startsWith(' ')) {
      // A context row is a line of both files.
      oldLine += 1
      newLine += 1
      removedRun = null
      addedRun = null
    }
  }
  for (const [file, lines] of untrackedFiles(root, paths)) {
    of(file).added.push(lines.map((text, index) => ({ line: index + 1, text })))
  }
  return byFile
}

/** The lines of each file under the paths that Git does not track yet and does not ignore. */
function untrackedFiles(root, paths) {
  const listed = git(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', ...paths])
  if (listed.status !== 0) {
    throw new Error(`git ls-files failed: ${listed.stderr.trim()}`)
  }
  // A link is listed too, and may point at a directory.
  const isRegularFile = (file) => lstatSync(join(root, file)).isFile()
  const files = listed.stdout.split('\0').filter((file) => file !== '' && isRegularFile(file))
  return files.map((file) => {
    const lines = readFileSync(join(root, file), 'utf8').split('\n')
    return [file, lines.at(-1) === '' ? lines.slice(0, -1) : lines]
  })
}

/**
 * The runs of consecutive lines the working tree no longer has, of the given files as the commit
 * held them. A deleted file is one run.
 */
function removedRuns(root, commit, paths) {
  const byFile = new Map()
  for (const [file, { removed }] of changedRuns(root, commit, paths)) {
    if (removed.length > 0 || existedAt(root, commit, file)) {
      byFile.set(file, removed)
    }
  }
  return byFile
}

module.exports = { MODES, changedRuns, comparisonCommit, existedAt, fileAt, removedRuns }
