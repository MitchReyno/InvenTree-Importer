#!/usr/bin/env node
// Closing-reference check: a pull request may close an issue only when it delivers the fix.
// It fails when the PR closes an issue while it changes no code, or while a `TODO(#n)` for that
// issue is still in the tree. The issues it closes are GitHub's closing references (body keywords
// and manual links) plus closing keywords in its title and commit messages, which a squash or
// merge commit carries onto `main`. On any event other than `pull_request` it does nothing.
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
        title
        closingIssuesReferences(first: 100) {
          pageInfo { hasNextPage }
          nodes { number repository { nameWithOwner } }
        }
      }
    }
  }
`
// GitHub's closing keywords, any case, before #n, owner/repo#n or an issue URL.
const CLOSING_KEYWORD =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b:?\s+(?:https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/|([\w.-]+\/[\w.-]+)?#)(\d+)/gi
// Room for a long-lived integration branch's commit messages; Node's default is 1 MiB.
const MAX_COMMIT_MESSAGE_BYTES = 64 * 1024 * 1024
const ADVICE =
  'Only the pull request that delivers the fix may close an issue. Write "Planned fix for #n" or "Related: #n" instead of a closing keyword (fix, close, resolve and their forms, with or without a colon) in the PR title, body and commit messages, and remove any manual link to the issue.'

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
    const local = reference.repository.toLowerCase() === repo.toLowerCase()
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

/** Issues that closing keywords in `texts` (a title, commit messages) would close in `repo`. */
function keywordReferences(texts, repo) {
  const references = []
  for (const text of texts) {
    for (const [, urlRepo, slugRepo, raw] of text.matchAll(CLOSING_KEYWORD)) {
      references.push({ number: Number(raw), repository: urlRepo || slugRepo || repo })
    }
  }
  return references
}

/** `references` without repeats, compared case-insensitively by repository and number. */
function uniqueReferences(references) {
  const seen = new Map()
  for (const reference of references) {
    const key = `${reference.repository.toLowerCase()}#${reference.number}`
    if (!seen.has(key)) {
      seen.set(key, reference)
    }
  }
  return [...seen.values()]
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

/** The pull request's live title and GitHub's closing references, so a rerun sees edits. */
function fetchPullRequest(repo, number) {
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
  const pullRequest = payload.data.repository.pullRequest
  const connection = pullRequest.closingIssuesReferences
  if (connection.pageInfo.hasNextPage) {
    throw new Error('the pull request closes more than 100 issues; raise the limit')
  }
  const references = connection.nodes.map((node) => ({
    number: node.number,
    repository: node.repository.nameWithOwner,
  }))
  return { title: String(pullRequest.title || ''), references }
}

/** The full messages of the pull request's own commits, from its event's base and head SHAs. */
function commitMessages(root, event) {
  const base = event.pull_request.base && event.pull_request.base.sha
  const head = event.pull_request.head && event.pull_request.head.sha
  const sha = /^[0-9a-f]{40}$/
  if (!sha.test(String(base)) || !sha.test(String(head))) {
    throw new Error('the pull_request event must carry full base and head SHAs')
  }
  const listed = spawnSync('git', ['log', '--format=%B%x00', `${base}..${head}`, '--'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: MAX_COMMIT_MESSAGE_BYTES,
  })
  if (listed.error || listed.status !== 0) {
    throw new Error(`git log failed: ${listed.error ? listed.error.message : listed.stderr}`)
  }
  return listed.stdout.split('\0')
}

function main() {
  if (process.env.GITHUB_EVENT_NAME !== 'pull_request') {
    console.log('Not a pull request; closing references are not checked.')
    return
  }
  const changesCode = parseChangesCode(process.env.CHANGES_CODE)
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))
  const repo = repository()
  const root = resolve(__dirname, '../..')
  // GitHub parses the body as Markdown, skipping code blocks, so its links stand for the body.
  const pullRequest = fetchPullRequest(repo, pullRequestNumber(event))
  const texts = [pullRequest.title, ...commitMessages(root, event)]
  const references = uniqueReferences([
    ...pullRequest.references,
    ...keywordReferences(texts, repo),
  ])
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

module.exports = {
  checkClosingReferences,
  commitMessages,
  keywordReferences,
  parseChangesCode,
  pullRequestNumber,
  uniqueReferences,
}
