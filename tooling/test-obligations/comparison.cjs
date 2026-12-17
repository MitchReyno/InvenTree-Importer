'use strict'

// The commit a tree under test is compared with, and what changed since it. See TESTING.md, "What
// a change ships".

const { spawnSync } = require('node:child_process')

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
 * The runs of consecutive lines the working tree no longer has, of the given files as the commit
 * held them. A deleted file is one run.
 */
function removedRuns(root, commit, paths) {
  if (paths.length === 0) {
    return new Map()
  }
  const diff = git(root, [
    'diff',
    '--no-renames',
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
  let runs = []
  let run = null
  let inHunk = false
  let oldLine = 0
  for (const line of diff.stdout.split('\n')) {
    const hunk = /^@@ -(\d+)/.exec(line)
    if (line.startsWith('diff --git ')) {
      inHunk = false
      run = null
    } else if (!inHunk && line.startsWith('--- a/')) {
      runs = []
      byFile.set(line.slice('--- a/'.length), runs)
    } else if (hunk) {
      inHunk = true
      run = null
      oldLine = Number(hunk[1]) - 1
    } else if (inHunk && line.startsWith('-')) {
      if (run === null) {
        run = []
        runs.push(run)
      }
      run.push({ line: oldLine, text: line.slice(1) })
      oldLine += 1
    } else {
      // A context row is a line of the old file too.
      oldLine += inHunk && line.startsWith(' ') ? 1 : 0
      run = null
    }
  }
  return byFile
}

module.exports = { MODES, comparisonCommit, existedAt, fileAt, removedRuns }
