'use strict'

const { runGit } = require('../impact-analysis/git.cjs')
const register = 'docs/PLANNED_FUNCTIONALITY.md'
const marker = 'openspec/register-retired.txt'

function notice(revision) {
  return (
    '> **Retired.** This historical copy is read-only. All instructions below applied before retirement. Use [OpenSpec planning](openspec.md) and `pnpm openspec:backlog` for current work.\n> [Original register and relative links](https://github.com/MitchReyno/InvenTree-Importer/blob/' +
    revision +
    '/' +
    register +
    ')\n\n'
  )
}

function verify(root, target, candidate, { index = false } = {}) {
  const git = (...args) => runGit(root, args).stdout.trim()
  if (git('rev-parse', '--is-shallow-repository') !== 'false') {
    throw new Error('Fetch full first-parent history before checking retirement')
  }
  const commit = (ref) => git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}')
  const tip = commit(target)
  // The index is a tree, not a commit: pre-commit must judge the staged register and marker.
  const head = index ? git('write-tree') : commit(candidate)
  const file = (sha, path) => {
    const entry = git('ls-tree', sha, '--', path)
    if (!entry.startsWith('100644 blob ')) {
      throw new Error('Expected regular file ' + path + ' at ' + sha)
    }
    return entry.split(/\s+/)[2]
  }
  // Follow the integration lineage, even when the marker was deleted or replaced later.
  const first = git('log', '--first-parent', '--reverse', '--format=%H', tip, '--', marker).split(
    '\n',
  )[0]
  const transition = first || head
  const parent = first ? commit(first + '^1') : tip
  const markerId = file(transition, marker)
  const baseline = runGit(root, ['cat-file', 'blob', markerId]).stdout
  if (!/^[a-f0-9]{40}\n$/.test(baseline)) {
    throw new Error('Invalid retirement marker')
  }
  const revision = baseline.trim()
  const source = file(parent, register)
  if (file(revision, register) !== source || git('merge-base', revision, parent) !== revision) {
    throw new Error('Reconcile register changes against the current target before retirement')
  }
  const snapshot = file(transition, register)
  const bytes = (id) => runGit(root, ['cat-file', 'blob', id], { encoding: null }).stdout
  if (!bytes(snapshot).equals(Buffer.concat([Buffer.from(notice(revision)), bytes(source)]))) {
    throw new Error(
      'Invalid initial register transition. Reconcile against the original reviewed cutover.',
    )
  }
  if (file(head, marker) !== markerId || file(head, register) !== snapshot) {
    throw new Error(
      'Restore the original retirement marker and snapshot. Transfer edits to the owning OpenSpec change.',
    )
  }
  return { transition, parent, revision }
}

function integrationTarget(root) {
  // CI judges a pull request from the main tip. A feature branch that merged main
  // has the retirement on a second-parent line, so HEAD is the wrong target.
  for (const ref of ['origin/main', 'main']) {
    const found = runGit(root, ['rev-parse', '--verify', '--quiet', ref + '^{commit}'], {
      allowStatus: [0, 1],
    })
    if (found.status === 0) {
      return ref
    }
  }
  return 'HEAD'
}

if (require.main === module) {
  const staged = process.argv.includes('--staged')
  if (staged) {
    if (process.argv.length !== 3) {
      throw new Error('Supply only --staged')
    }
    console.log(verify(process.cwd(), integrationTarget(process.cwd()), 'HEAD', { index: true }))
  } else {
    const pr = process.env.GITHUB_EVENT_NAME === 'pull_request'
    if (pr) {
      runGit(process.cwd(), ['rev-parse', '--verify', 'HEAD^2'])
    }
    console.log(verify(process.cwd(), pr ? 'HEAD^1' : 'HEAD', 'HEAD'))
  }
}
module.exports = { verify, marker, register, notice }
