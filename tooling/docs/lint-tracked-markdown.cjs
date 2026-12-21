'use strict'

// Pre-commit counterpart of `pnpm lint:markdown`: lint tracked Markdown only, so an untracked
// draft cannot fail a commit that CI would accept. Remark reads the working tree. During a
// commit, pre-commit stashes unstaged tracked edits first, so those bytes are the index.
// `pnpm hooks:check` and a direct run lint the working tree.
//
// Selection follows CI: inspect the staged diff, including deletions and both sides of a
// rename. An empty staged diff lints every tracked file, which is what `--all-files` needs.

const { existsSync } = require('node:fs')
const { join } = require('node:path')
const {
  changedFiles,
  repositoryRoot,
  stagedSource,
  trackedFiles,
} = require('../impact-analysis/git.cjs')
const { isRemarkMarkdown, remarkFiles } = require('./remark-files.cjs')
const { selectsMarkdownLint } = require('./markdown-ci-paths.cjs')

const root = repositoryRoot(process.cwd())
const staged = changedFiles(root, stagedSource(root))
const selected =
  staged.length === 0 ||
  staged.some(
    (change) =>
      selectsMarkdownLint(change.path) ||
      (change.oldPath !== null && selectsMarkdownLint(change.oldPath)),
  )

if (!selected) {
  process.exit(0)
}

const files = trackedFiles(root, { kind: 'index' })
  .map((entry) => entry.path)
  .filter((path) => isRemarkMarkdown(path))
const args = [
  '--ignore-pattern',
  '.claude/worktrees/**',
  '--ignore-pattern',
  '.amp/**',
  '--frail',
  '--no-stdout',
  '--silently-ignore',
]

if (!files.length) {
  process.exit(0)
}
if (existsSync(join(root, '.gitignore'))) {
  args.unshift('--ignore-path', '.gitignore')
}

process.exit(remarkFiles(root, args, files, { lintIgnores: true }))
