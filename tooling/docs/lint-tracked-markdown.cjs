'use strict'

// Pre-commit counterpart of `pnpm lint:markdown`: lint tracked Markdown only, so an untracked
// draft cannot fail a commit that CI would accept. Remark still reads the working tree; pre-commit
// stashes unstaged tracked edits first, so those bytes are the index.

const { spawnSync } = require('node:child_process')
const { trackedFiles, repositoryRoot } = require('../impact-analysis/git.cjs')

const markdown = /\.(?:md|markdown|mdown|mkdn|mkd|mkdown)$/i
const root = repositoryRoot(process.cwd())
const files = trackedFiles(root, { kind: 'index' })
  .map((entry) => entry.path)
  .filter((path) => markdown.test(path))

if (!files.length) {
  process.exit(0)
}

const result = spawnSync(
  'pnpm',
  [
    'exec',
    'remark',
    '--ignore-path',
    '.gitignore',
    '--ignore-pattern',
    '.claude/worktrees/**',
    '--ignore-pattern',
    '.amp/**',
    '--frail',
    '--no-stdout',
    '--silently-ignore',
    '--',
    ...files,
  ],
  { cwd: root, stdio: 'inherit' },
)
if (result.error) {
  throw result.error
}
process.exit(result.status ?? 1)
