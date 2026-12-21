'use strict'

// Same Markdown job selection as `.github/scripts/ci_paths.py`: lowercase suffixes, workspace
// inputs, remark config, `.gitignore`, and any workflow or CI-script change.

const markdownSuffixes = new Set(['.md', '.markdown', '.mdown', '.mkdn', '.mkd', '.mkdown'])
const workspaceInputs = new Set([
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  '.node-version',
])

function suffixOf(path) {
  const base = path.slice(path.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  return dot < 0 ? '' : base.slice(dot).toLowerCase()
}

function selectsMarkdownLint(path) {
  const markdown = markdownSuffixes.has(suffixOf(path))
  if (!markdown && (path.startsWith('.github/workflows/') || path.startsWith('.github/scripts/'))) {
    return true
  }
  return (
    markdown || workspaceInputs.has(path) || path.startsWith('.remark') || path === '.gitignore'
  )
}

module.exports = { selectsMarkdownLint }
