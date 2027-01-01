'use strict'

// The commit a tree under test is compared with, and what changed since it. See TESTING.md, "What
// a change ships".

const { spawnSync } = require('node:child_process')
const { lstatSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

// `first-parent` is CI's: a pull request job tests the merge commit, whose first parent is the
// base branch's tip, and a push to `main` compares with the tip before it.
// TODO(#1300): a push of several commits compares only its last one.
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
 * coverage reports number them. A deleted file is one removed run, and a tracked new file one
 * added run. A rename is a deleted file and a new one.
 */
function changedRuns(root, commit, paths) {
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
  return runsOf(diff.stdout)
}

/** The removed and added runs of each file in a unified diff with no context lines. */
function runsOf(diffText) {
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
  for (const line of diffText.split('\n')) {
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
  return byFile
}

/** The files under the paths that Git does not track yet and does not ignore. */
function untrackedFiles(root, paths) {
  const listed = git(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', ...paths])
  if (listed.status !== 0) {
    throw new Error(`git ls-files failed: ${listed.stderr.trim()}`)
  }
  // A link is listed too, and may point at a directory.
  const isRegularFile = (file) => lstatSync(join(root, file)).isFile()
  return listed.stdout.split('\0').filter((file) => file !== '' && isRegularFile(file))
}

/**
 * The files under the paths that differ from the commit: each `file` as the working tree names
 * it, or null when it is deleted, with the path it had at the commit as `old`, or null when it
 * is new. Git pairs a renamed file with the one it replaces, and an untracked file is new.
 */
function changedFiles(root, commit, paths) {
  if (paths.length === 0) {
    return []
  }
  const args = ['diff', '--find-renames', '--name-status', '-z', commit, '--', ...paths]
  const listed = git(root, args)
  if (listed.status !== 0) {
    throw new Error(`git diff against ${commit} failed: ${listed.stderr.trim()}`)
  }
  const fields = listed.stdout.split('\0')
  const files = []
  for (let index = 0; index < fields.length - 1; index += 1) {
    const status = fields[index][0]
    const first = fields[index + 1]
    index += 1
    if (status === 'R' || status === 'C') {
      // A copy's source is still there, so the copy is a new file.
      files.push({ file: fields[index + 1], old: status === 'R' ? first : null })
      index += 1
    } else if (status === 'D') {
      files.push({ file: null, old: first })
    } else {
      files.push({ file: first, old: status === 'A' ? null : first })
    }
  }
  return [...files, ...untrackedFiles(root, paths).map((file) => ({ file, old: null }))]
}

/**
 * The runs of lines one text lacks and the other has gained, as `changedRuns` gives them for a
 * file. The texts need not be files of the repository.
 */
function textRuns(oldText, newText) {
  const directory = mkdtempSync(join(tmpdir(), 'test-obligations-diff-'))
  try {
    writeFileSync(join(directory, 'old'), oldText)
    writeFileSync(join(directory, 'new'), newText)
    const args = ['diff', '--no-index', '--no-color', '--unified=0', '--inter-hunk-context=0']
    const diff = git(directory, [...args, '--src-prefix=a/', '--dst-prefix=b/', 'old', 'new'])
    // 1 says the texts differ.
    if (diff.status !== 0 && diff.status !== 1) {
      throw new Error(`git diff of two texts failed: ${diff.stderr.trim()}`)
    }
    const runs = runsOf(diff.stdout)
    return { removed: runs.get('old')?.removed ?? [], added: runs.get('new')?.added ?? [] }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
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

module.exports = {
  MODES,
  changedFiles,
  changedRuns,
  comparisonCommit,
  existedAt,
  fileAt,
  removedRuns,
  textRuns,
}
