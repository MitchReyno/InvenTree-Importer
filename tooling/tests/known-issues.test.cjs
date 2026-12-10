'use strict'

const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const test = require('node:test')

const { checkKnownIssues, issueFromNode, readTracked } = require('../known-issues/check.cjs')

// Built at runtime so this file is not itself a live TODO.
function todo(number) {
  return ['TODO', `(#${number})`].join('')
}

function oldTodo(id) {
  return ['TODO', `(${id})`].join('')
}

function issue(number, { state = 'OPEN', labels = ['known-issue'], priority = 'Medium' } = {}) {
  return { number, state, priority, labels: labels.map((name) => ({ name })) }
}

const issues = [
  issue(1, { priority: 'High' }),
  issue(2, { state: 'CLOSED' }),
  issue(3, { priority: 'Low', state: 'open' }),
]

test('TODOs naming open known issues pass', () => {
  const files = [{ path: 'a.ts', text: `// ${todo(1)}: wrong\n// ${todo(3)}: later` }]

  assert.deepEqual(checkKnownIssues(issues, files), [])
})

test('a TODO naming a missing or closed issue fails with its location', () => {
  const text = ['x', todo(2), todo(9)].join('\n')

  assert.deepEqual(checkKnownIssues(issues, [{ path: 'a.ts', text }]), [
    `a.ts:2: ${todo(2)} names a closed issue`,
    `a.ts:3: ${todo(9)} names no known-issue`,
  ])
})

test('a TODO in the old file-id form fails', () => {
  const text = `// ${oldTodo('KI-018')}: still the file id`

  assert.deepEqual(checkKnownIssues(issues, [{ path: 'a.ts', text }]), [
    `a.ts:1: ${oldTodo('KI-018')} is not an issue number; use TODO(#n)`,
  ])
})

test('a known issue needs the known-issue label and a Priority field, not a priority label', () => {
  const files = [
    issue(10, { labels: ['priority: High'], priority: 'High' }),
    issue(11, { priority: null }),
    issue(12, { labels: ['known-issue', 'priority: Low'], priority: 'Low' }),
    issue(13, { priority: 'Urgent' }),
    issue(14),
    issue(14),
  ]

  assert.deepEqual(checkKnownIssues(files, []), [
    '#10 has no known-issue label',
    '#10 has a priority label (priority: High)',
    '#11 has Priority none',
    '#12 has a priority label (priority: Low)',
    '#13 has Priority "Urgent"',
    '#14 is listed more than once',
  ])
})

test('string labels are accepted', () => {
  const listed = [{ number: 4, state: 'OPEN', labels: ['known-issue'], priority: 'Critical' }]

  assert.deepEqual(checkKnownIssues(listed, [{ path: 'a.ts', text: todo(4) }]), [])
})

test('a GraphQL issue node keeps the Priority field and its labels', () => {
  const node = {
    number: 7,
    state: 'OPEN',
    labels: { nodes: [{ name: 'known-issue' }] },
    issueFieldValues: {
      nodes: [
        {},
        { name: 'High', field: { name: 'Priority' } },
        { name: 'Low', field: { name: 'Effort' } },
      ],
    },
  }

  assert.deepEqual(issueFromNode(node), {
    number: 7,
    state: 'OPEN',
    labels: ['known-issue'],
    priority: 'High',
  })
  assert.equal(
    issueFromNode({
      number: 8,
      state: 'CLOSED',
      labels: { nodes: [] },
      issueFieldValues: { nodes: [] },
    }).priority,
    null,
  )
})

test('a tracked file missing from the working tree is skipped, but an unreadable one fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'known-issues-'))
  try {
    writeFileSync(join(root, 'kept.ts'), 'kept')
    writeFileSync(join(root, 'locked.ts'), 'unseen')
    assert.deepEqual(readTracked(root, ['kept.ts', 'deleted.ts']), [
      { path: 'kept.ts', text: 'kept' },
    ])
    chmodSync(join(root, 'locked.ts'), 0o000)
    assert.throws(() => readTracked(root, ['locked.ts']), /cannot read locked\.ts/)
  } finally {
    chmodSync(join(root, 'locked.ts'), 0o600)
    rmSync(root, { recursive: true })
  }
})

const {
  checkClosingReferences,
  parseChangesCode,
  pullRequestNumber,
} = require('../known-issues/closing-references.cjs')

const REPO = 'owner/repo'
const CLOSING_SCRIPT = join(__dirname, '..', 'known-issues', 'closing-references.cjs')

function closes(...numbers) {
  return numbers.map((number) => ({ number, repository: REPO }))
}

test('a docs-only pull request that closes an issue fails', () => {
  const problems = checkClosingReferences({
    references: closes(418),
    changesCode: false,
    files: [{ path: 'docs/plan.md', text: 'Planned fix: #418' }],
    repo: REPO,
  })

  assert.deepEqual(problems, ['#418: this pull request changes only docs, plans or comments'])
})

test('a fix that leaves a TODO for its issue fails with every location', () => {
  const files = [
    { path: 'a.ts', text: `x\n// ${todo(5)}: still wrong` },
    { path: 'b.ts', text: `// ${todo(5)}: here too\n// ${todo(6)}: another issue` },
  ]

  assert.deepEqual(
    checkClosingReferences({ references: closes(5), changesCode: true, files, repo: REPO }),
    [`#5: ${todo(5)} is still at a.ts:2, b.ts:1`],
  )
})

test('a fix that removed its TODOs, or a pull request closing nothing, passes', () => {
  const files = [{ path: 'a.ts', text: `// ${todo(6)}: another issue` }]

  assert.deepEqual(
    checkClosingReferences({ references: closes(5), changesCode: true, files, repo: REPO }),
    [],
  )
  assert.deepEqual(
    checkClosingReferences({ references: [], changesCode: false, files, repo: REPO }),
    [],
  )
})

test('an issue in another repository is named in full and not matched to TODOs', () => {
  const references = [{ number: 6, repository: 'other/repo' }]
  const files = [{ path: 'a.ts', text: todo(6) }]

  assert.deepEqual(checkClosingReferences({ references, changesCode: true, files, repo: REPO }), [])
  assert.deepEqual(checkClosingReferences({ references, changesCode: false, files, repo: REPO }), [
    'other/repo#6: this pull request changes only docs, plans or comments',
  ])
})

test('the change classification and pull request number must be present', () => {
  assert.equal(parseChangesCode('true'), true)
  assert.equal(parseChangesCode('false'), false)
  assert.throws(() => parseChangesCode(''), /CHANGES_CODE must be true or false/)
  assert.throws(() => parseChangesCode(undefined), /CHANGES_CODE must be true or false/)
  assert.equal(pullRequestNumber({ pull_request: { number: 42 } }), 42)
  assert.throws(() => pullRequestNumber({}), /no pull request number/)
})

/** Runs the check as CI does, with `gh` replaced by a script that records its arguments and prints `reply`. */
function runClosingCheck({ event, changesCode, reply }) {
  const root = mkdtempSync(join(tmpdir(), 'closing-references-'))
  try {
    const eventPath = join(root, 'event.json')
    writeFileSync(eventPath, JSON.stringify({ pull_request: { number: 42 } }))
    writeFileSync(join(root, 'reply.json'), JSON.stringify(reply))
    const argsPath = join(root, 'gh-args')
    const gh = join(root, 'gh')
    writeFileSync(
      gh,
      `#!/bin/sh\nprintf '%s\\n' "$@" > "$0-args"\ncat "$(dirname "$0")/reply.json"\n`,
    )
    chmodSync(gh, 0o755)
    const run = spawnSync(process.execPath, [CLOSING_SCRIPT], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${root}:${process.env.PATH}`,
        GITHUB_EVENT_NAME: event,
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_REPOSITORY: REPO,
        CHANGES_CODE: changesCode,
      },
    })
    const args = existsSync(argsPath) ? readFileSync(argsPath, 'utf8').split('\n') : []
    return { ...run, args }
  } finally {
    rmSync(root, { recursive: true })
  }
}

function referencesReply(numbers) {
  const nodes = numbers.map((number) => ({ number, repository: { nameWithOwner: REPO } }))
  return {
    data: {
      repository: {
        pullRequest: {
          closingIssuesReferences: { pageInfo: { hasNextPage: false }, nodes },
        },
      },
    },
  }
}

test('the closing check is skipped, without calling GitHub, on an event other than a pull request', () => {
  const run = runClosingCheck({ event: 'push', changesCode: '', reply: referencesReply([1]) })

  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /Not a pull request/)
  assert.deepEqual(run.args, [])
})

test('the closing check reads the pull request references and fails a docs-only change', () => {
  const failed = runClosingCheck({
    event: 'pull_request',
    changesCode: 'false',
    reply: referencesReply([999999]),
  })

  assert.equal(failed.status, 1, failed.stderr)
  assert.match(failed.stderr, /#999999: this pull request changes only docs, plans or comments/)
  assert.match(failed.stderr, /"Planned fix: #n" or "Related: #n"/)
  for (const argument of ['owner=owner', 'name=repo', 'number=42']) {
    assert.ok(failed.args.includes(argument), `gh was not given ${argument}: ${failed.args}`)
  }

  const passed = runClosingCheck({
    event: 'pull_request',
    changesCode: 'true',
    reply: referencesReply([999999]),
  })

  assert.equal(passed.status, 0, passed.stderr)
  assert.match(passed.stdout, /Checked 1 closing reference/)
})
