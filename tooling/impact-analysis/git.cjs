'use strict'

// Git reads for the impact-analysis tools. Every read names its source: the index (what the next
// commit holds) or a commit. The index is the one `git commit` uses, including the temporary index
// of `git commit -a` or `git commit <paths>`, because GIT_INDEX_FILE passes through.

const { spawnSync } = require('node:child_process')
const { resolve } = require('node:path')

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
const ZERO_SHA = /^0+$/
const MAX_OUTPUT_BYTES = 512 * 1024 * 1024

function runGit(cwd, args, { input, allowStatus = [0], encoding = 'utf8' } = {}) {
  const result = spawnSync('git', args, {
    cwd,
    input: input === undefined ? undefined : Buffer.from(input),
    encoding,
    maxBuffer: MAX_OUTPUT_BYTES,
  })
  if (result.error) {
    throw result.error
  }
  if (!allowStatus.includes(result.status)) {
    const stderr = Buffer.isBuffer(result.stderr) ? result.stderr.toString('utf8') : result.stderr
    throw new Error(`git ${args.join(' ')} failed with status ${result.status}: ${stderr.trim()}`)
  }
  return result
}

function repositoryRoot(cwd) {
  return runGit(cwd, ['rev-parse', '--show-toplevel']).stdout.trim()
}

/** The worktree's own git directory for `name`, so each worktree keeps its own records. */
function gitPath(root, name) {
  const relative = runGit(root, ['rev-parse', '--git-path', name]).stdout.trim()
  return resolve(root, relative)
}

function resolveCommit(root, ref) {
  const result = runGit(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
    allowStatus: [0, 1],
  })
  return result.status === 0 ? result.stdout.trim() : null
}

/** What the changes are measured from, and where their new content is read. */
function stagedSource(root) {
  const head = resolveCommit(root, 'HEAD')
  const mergeHead = resolveCommit(root, 'MERGE_HEAD')
  return { kind: 'index', base: head ?? EMPTY_TREE, mergeHead }
}

function branchSource(root, baseRef) {
  const base = resolveCommit(root, baseRef)
  if (!base) {
    throw new Error(`unknown base ref: ${baseRef}`)
  }
  const head = resolveCommit(root, 'HEAD')
  const mergeBase = runGit(root, ['merge-base', base, head]).stdout.trim()
  return { kind: 'commit', base: mergeBase, head, mergeHead: null }
}

function blobOrNull(sha) {
  return ZERO_SHA.test(sha) ? null : sha
}

/** Parse `git diff --raw -z` output into one record per changed path. */
function parseRawDiff(output) {
  const fields = output.split('\0')
  const changes = []
  let index = 0
  while (index < fields.length && fields[index].startsWith(':')) {
    const [oldMode, newMode, oldBlob, newBlob, status] = fields[index].slice(1).split(' ')
    const letter = status[0]
    const hasTwoPaths = letter === 'R' || letter === 'C'
    const oldPath = fields[index + 1]
    const path = hasTwoPaths ? fields[index + 2] : oldPath
    changes.push({
      status: letter,
      path,
      oldPath: letter === 'A' ? null : oldPath,
      oldMode,
      newMode,
      oldBlob: blobOrNull(oldBlob),
      newBlob: blobOrNull(newBlob),
    })
    index += hasTwoPaths ? 3 : 2
  }
  return changes
}

function changedFiles(root, source) {
  const args = ['diff', '--raw', '-z', '-M', '--no-abbrev', '--no-ext-diff', '--no-textconv']
  const range = source.kind === 'index' ? ['--cached', source.base] : [source.base, source.head]
  const output = runGit(root, [...args, ...range, '--']).stdout
  return parseRawDiff(output)
}

/** The `{ blob, mode }` of `path` in `commit`, or null when the commit lacks it. */
function entryAt(root, commit, path) {
  const result = runGit(root, ['ls-tree', '-z', commit, '--', path])
  const entry = result.stdout.split('\0')[0]
  if (!entry) {
    return null
  }
  const [mode, , blob] = entry.split('\t')[0].split(' ')
  return { blob, mode }
}

/** Text of a tracked file in the source (the index or a commit), or null when it is not there. */
function readTrackedText(root, source, path) {
  const spec = source.kind === 'index' ? `:${path}` : `${source.head}:${path}`
  const result = runGit(root, ['cat-file', 'blob', spec], { allowStatus: [0, 128] })
  return result.status === 0 ? result.stdout : null
}

/** Every tracked file in the source, as `{ path, blob }`. Conflict stages are left out. */
function trackedFiles(root, source) {
  if (source.kind === 'index') {
    const output = runGit(root, ['ls-files', '-s', '-z']).stdout
    return output
      .split('\0')
      .filter(Boolean)
      .map(parseIndexEntry)
      .filter((entry) => entry.stage === '0')
  }
  const output = runGit(root, ['ls-tree', '-r', '-z', source.head]).stdout
  return output.split('\0').filter(Boolean).map(parseTreeEntry)
}

function parseIndexEntry(line) {
  const [meta, path] = splitOnce(line, '\t')
  const [mode, blob, stage] = meta.split(' ')
  return { path, blob, mode, stage }
}

function parseTreeEntry(line) {
  const [meta, path] = splitOnce(line, '\t')
  const [mode, , blob] = meta.split(' ')
  return { path, blob, mode }
}

function splitOnce(text, separator) {
  const at = text.indexOf(separator)
  return [text.slice(0, at), text.slice(at + separator.length)]
}

/** Read blobs in one `git cat-file --batch` call. Missing ids map to nothing. */
function readBlobs(root, shas) {
  const unique = [...new Set(shas.filter(Boolean))]
  const blobs = new Map()
  if (unique.length === 0) {
    return blobs
  }
  const output = runGit(root, ['cat-file', '--batch'], {
    input: `${unique.join('\n')}\n`,
    encoding: 'buffer',
  }).stdout
  let offset = 0
  while (offset < output.length) {
    const headerEnd = output.indexOf(0x0a, offset)
    const header = output.subarray(offset, headerEnd).toString('utf8').split(' ')
    offset = headerEnd + 1
    if (header[1] === 'missing') {
      continue
    }
    const size = Number(header[2])
    blobs.set(header[0], output.subarray(offset, offset + size))
    offset += size + 1
  }
  return blobs
}

/** Hunks of a zero-context diff between two blobs; either side may be absent. */
function diffHunks(root, oldBlob, newBlob) {
  if (!oldBlob || !newBlob) {
    return null
  }
  const output = runGit(root, [
    'diff',
    '-U0',
    '--no-color',
    '--no-ext-diff',
    oldBlob,
    newBlob,
  ]).stdout
  const hunks = []
  for (const match of output.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    hunks.push({
      oldStart: Number(match[1]),
      oldCount: match[2] === undefined ? 1 : Number(match[2]),
      newStart: Number(match[3]),
      newCount: match[4] === undefined ? 1 : Number(match[4]),
    })
  }
  return hunks
}

// Generated output follows its sources, and git's multi-pattern search is very slow on the
// largest generated files, so searches skip them.
const SKIPPED_BY_SEARCH = [':(exclude,glob)**/generated/**']

/**
 * Search tracked text files of the source, except generated ones. Returns `{ path, line, text }`
 * for each matching line. `patterns` are fixed strings unless `regex` is set.
 */
function searchTracked(
  root,
  source,
  patterns,
  { word = false, regex = false, pathspecs = [] } = {},
) {
  if (patterns.length === 0) {
    return []
  }
  // Explicit output flags, so a user's grep settings (such as grep.column) cannot change the format.
  const args = ['grep', '-n', '--no-column', '-I', '-z', '--no-color', regex ? '-E' : '-F']
  if (word) {
    args.push('-w')
  }
  for (const pattern of patterns) {
    args.push('-e', pattern)
  }
  const where = source.kind === 'index' ? ['--cached'] : [source.head]
  const result = runGit(root, [...args, ...where, '--', ...SKIPPED_BY_SEARCH, ...pathspecs], {
    allowStatus: [0, 1],
  })
  const prefix = source.kind === 'index' ? '' : `${source.head}:`
  return result.stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [path, lineNumber, text] = line.split('\0')
      return { path: path.slice(prefix.length), line: Number(lineNumber), text }
    })
}

module.exports = {
  EMPTY_TREE,
  branchSource,
  changedFiles,
  diffHunks,
  entryAt,
  gitPath,
  searchTracked,
  parseRawDiff,
  readBlobs,
  readTrackedText,
  repositoryRoot,
  runGit,
  stagedSource,
  trackedFiles,
}
