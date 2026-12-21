'use strict'

// Format and lint the Markdown paths pre-commit passes. Skip files `.gitignore` matches, and
// the same local folders `pnpm lint:markdown` skips, so a force-added ignored file cannot fail
// a commit CI would accept.

const { existsSync } = require('node:fs')
const { join } = require('node:path')
const { repositoryRoot } = require('../impact-analysis/git.cjs')
const { remarkFiles } = require('./remark-files.cjs')

const root = repositoryRoot(process.cwd())
const files = process.argv.slice(2)
const args = [
  '--ignore-pattern',
  '.claude/worktrees/**',
  '--ignore-pattern',
  '.amp/**',
  '--frail',
  '--output',
  '--silently-ignore',
]

if (!files.length) {
  process.exit(0)
}
if (existsSync(join(root, '.gitignore'))) {
  args.unshift('--ignore-path', '.gitignore')
}

process.exit(remarkFiles(root, args, files, { lintIgnores: true }))
