'use strict'

// Remark treats an explicit path with glob syntax as a pattern, so a tracked name such as
// `docs/[draft].md` or `docs/@(draft).md` can lint a different file or none. Pass those names
// on stdin instead. Stdin skips Remark's ignore walk, so apply the root `.gitignore` only.

const { spawnSync } = require('node:child_process')
const { existsSync, readFileSync } = require('node:fs')
const { join } = require('node:path')
const ignore = require('ignore')

// Same list `remark .` discovers, matched case-sensitively.
const remarkExtensions = new Set([
  'md',
  'markdown',
  'mdown',
  'mkdn',
  'mkd',
  'mdwn',
  'mkdown',
  'ron',
])
// Parentheses cover extglob forms such as `@(draft)` that Remark's glob treats as magic.
const globMagic = /[*?[\]{}()]/

function isRemarkMarkdown(path) {
  const dot = path.lastIndexOf('.')
  if (dot < 0) {
    return false
  }
  return remarkExtensions.has(path.slice(dot + 1))
}

function rootIgnore(root) {
  const file = join(root, '.gitignore')
  if (!existsSync(file)) {
    return null
  }
  return ignore().add(readFileSync(file, 'utf8'))
}

function ignoredByLintPattern(path) {
  return (
    path === '.claude/worktrees' ||
    path.startsWith('.claude/worktrees/') ||
    path === '.amp' ||
    path.startsWith('.amp/')
  )
}

function runRemark(root, args, files) {
  const result = spawnSync('pnpm', ['exec', 'remark', ...args, '--', ...files], {
    cwd: root,
    stdio: 'inherit',
  })
  if (result.error) {
    throw result.error
  }
  return result.status ?? 1
}

function runRemarkStdin(root, args, path) {
  const result = spawnSync('pnpm', ['exec', 'remark', ...args, '--file-path', path], {
    cwd: root,
    input: readFileSync(join(root, path)),
    stdio: ['pipe', 'inherit', 'inherit'],
  })
  if (result.error) {
    throw result.error
  }
  return result.status ?? 1
}

function remarkFiles(root, args, files, { lintIgnores = false } = {}) {
  const matcher = rootIgnore(root)
  const plain = []
  const magic = []
  for (const path of files) {
    if (globMagic.test(path)) {
      magic.push(path)
    } else {
      plain.push(path)
    }
  }

  let status = 0
  if (plain.length) {
    status = runRemark(root, args, plain) || status
  }
  for (const path of magic) {
    if (matcher?.ignores(path) || (lintIgnores && ignoredByLintPattern(path))) {
      continue
    }
    status = runRemarkStdin(root, args, path) || status
  }
  return status
}

module.exports = { isRemarkMarkdown, remarkFiles }
