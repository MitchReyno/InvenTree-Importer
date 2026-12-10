#!/usr/bin/env node
// Closing-reference check: a pull request may close an issue only when it delivers the fix.
// It fails when the PR closes an issue (a closing keyword in its body or commits, or a manual
// link) while it changes no code, or while a `TODO(#n)` for that issue is still in the tree.
// On any event other than `pull_request` it does nothing.
//
// Usage: CHANGES_CODE=true|false node tooling/known-issues/closing-references.cjs
'use strict'

const { spawnSync } = require('node:child_process')
const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')

const { readTracked, repository, todoReferences, trackedFiles } = require('./check.cjs')

const REFERENCES_QUERY = `
  query($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
      pullRequest(number: $number) {
        closingIssuesReferences(first: 100) {
          pageInfo { hasNextPage }
          nodes { number repository { nameWithOwner } }
        }
      }
    }
  }
`
const ADVICE =
  'Only the pull request that delivers the fix may close an issue. Write "Planned fix: #n" or "Related: #n" instead of a closing keyword (fix, close, resolve and their forms), in the PR body and in commit messages, and remove any manual link to the issue.'

/**
 * Problems with the issues a pull request would close.
 *
 * `references` are `{ number, repository }`; `changesCode` says whether the change selects any
 * tests; `files` are the checked-out tree's `{ path, text }`; `repo` is this repository's owner/name.
 */
function checkClosingReferences({ references, changesCode, files, repo }) {
  const todos = todoReferences(files)
  const problems = []
  for (const reference of references) {
    const local = reference.repository === repo
    const name = local ? `#${reference.number}` : `${reference.repository}#${reference.number}`
    if (!changesCode) {
      problems.push(`${name}: this pull request changes only docs, plans or comments`)
    }
    if (local) {
      const remaining = todos.filter((todo) => todo.number === reference.number)
      if (remaining.length > 0) {
        const where = remaining.map((todo) => todo.where).join(', ')
        problems.push(`${name}: TODO(#${reference.number}) is still at ${where}`)
      }
    }
  }
  return problems
}

/** `true` or `false` from the CHANGES_CODE value; anything else is a workflow fault. */
function parseChangesCode(value) {
  if (value === 'true' || value === 'false') {
    return value === 'true'
  }
  throw new Error(`CHANGES_CODE must be true or false, got ${JSON.stringify(value)}`)
}

/** The pull request number from a `pull_request` event payload. */
function pullRequestNumber(event) {
  const number = event && event.pull_request && event.pull_request.number
  if (!Number.isInteger(number) || number <= 0) {
    throw new Error('the pull_request event has no pull request number')
  }
  return number
}

function fetchClosingReferences(repo, number) {
  const [owner, name] = repo.split('/')
  const listed = spawnSync(
    'gh',
    [
      'api',
      'graphql',
      '-f',
      `query=${REFERENCES_QUERY}`,
      '-f',
      `owner=${owner}`,
      '-f',
      `name=${name}`,
      '-F',
      `number=${number}`,
    ],
    { encoding: 'utf8' },
  )
  if (listed.status !== 0) {
    throw new Error(`gh api graphql failed: ${listed.stderr}`)
  }
  const payload = JSON.parse(listed.stdout)
  if (payload.errors) {
    throw new Error(`gh api graphql failed: ${JSON.stringify(payload.errors)}`)
  }
  const connection = payload.data.repository.pullRequest.closingIssuesReferences
  if (connection.pageInfo.hasNextPage) {
    throw new Error('the pull request closes more than 100 issues; raise the limit')
  }
  return connection.nodes.map((node) => ({
    number: node.number,
    repository: node.repository.nameWithOwner,
  }))
}

function main() {
  if (process.env.GITHUB_EVENT_NAME !== 'pull_request') {
    console.log('Not a pull request; closing references are not checked.')
    return
  }
  const changesCode = parseChangesCode(process.env.CHANGES_CODE)
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))
  const repo = repository()
  const references = fetchClosingReferences(repo, pullRequestNumber(event))
  const root = resolve(__dirname, '../..')
  const files = readTracked(root, trackedFiles(root))
  const problems = checkClosingReferences({ references, changesCode, files, repo })
  for (const problem of problems) {
    console.error(problem)
  }
  if (problems.length > 0) {
    console.error(ADVICE)
    process.exitCode = 1
    return
  }
  console.log(`Checked ${references.length} closing reference(s).`)
}

if (require.main === module) {
  main()
}

module.exports = { checkClosingReferences, parseChangesCode, pullRequestNumber }
