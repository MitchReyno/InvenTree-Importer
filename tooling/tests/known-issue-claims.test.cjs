'use strict'

const assert = require('node:assert/strict')
const { spawn, spawnSync } = require('node:child_process')
const {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const test = require('node:test')

const { nextId, normalizeRemote, run, staleReason, withLock } = require('../known-issues/claim.cjs')

const CLI = resolve(__dirname, '../known-issues/claim.cjs')
const DAY_MS = 24 * 60 * 60 * 1000
const GIT_ENV = {
  GIT_AUTHOR_NAME: 'Claims Test',
  GIT_AUTHOR_EMAIL: 'claims@example.invalid',
  GIT_COMMITTER_NAME: 'Claims Test',
  GIT_COMMITTER_EMAIL: 'claims@example.invalid',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
}

function git(cwd, ...args) {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...GIT_ENV },
  })
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout.trim()
}

function entryText(title) {
  return `# ${title}\n\n- **Status:** Open\n- **Priority:** Medium\n`
}

/** A bare origin whose `main` holds KI-001, two clones of it, and a claims file of their own. */
function world(t) {
  const root = mkdtempSync(join(tmpdir(), 'known-issue-claims-'))
  const origin = join(root, 'origin.git')
  git(root, 'init', '--quiet', '--bare', '--initial-branch=main', origin)
  const seed = join(root, 'seed')
  git(root, 'clone', '--quiet', origin, seed)
  mkdirSync(join(seed, 'docs/known-issues'), { recursive: true })
  writeFileSync(join(seed, 'docs/known-issues/KI-001.md'), entryText('First'))
  git(seed, 'add', '.')
  git(seed, 'commit', '--quiet', '-m', 'first entry')
  git(seed, 'push', '--quiet', 'origin', 'HEAD:main')
  const clone = (name, branch) => {
    const dir = join(root, name)
    git(root, 'clone', '--quiet', origin, dir)
    git(dir, 'switch', '--quiet', '-c', branch)
    return dir
  }
  const claims = join(root, 'agents', 'known-issue-claims.json')
  const saved = { ...process.env }
  Object.assign(process.env, GIT_ENV, { KNOWN_ISSUE_CLAIMS_FILE: claims })
  t.after(() => {
    process.env = saved
    rmSync(root, { recursive: true, force: true })
  })
  return { root, seed, clone, claims }
}

function claim(dir, subject, extra = []) {
  return run(['claim', '--subject', subject, '--base', 'origin/main', ...extra], dir).trim()
}

function storedClaims(path) {
  return JSON.parse(readFileSync(path, 'utf8')).claims
}

test('remote URLs in https, ssh and scp form name the same repository', () => {
  const expected = 'github.com/owner/repo'
  assert.equal(normalizeRemote('https://github.com/Owner/Repo.git'), expected)
  assert.equal(normalizeRemote('ssh://git@github.com/Owner/Repo'), expected)
  assert.equal(normalizeRemote('git@github.com:Owner/Repo.git'), expected)
})

test('the next ID is one above every ID in use', () => {
  assert.equal(nextId([]), 'KI-001')
  assert.equal(nextId([3, 7, 5]), 'KI-008')
  assert.equal(nextId([999]), 'KI-1000')
})

test('a claim is stale once merged, once its branch is gone, or after 30 days', () => {
  const now = Date.parse('2026-12-31T00:00:00Z')
  const claim = { id: 'KI-004', branch: 'fix/x', claimedAt: '2026-12-30T00:00:00Z' }
  const live = { base: 'origin/main', inBase: false, branchExists: true }

  assert.equal(staleReason(claim, live, now), undefined)
  assert.equal(staleReason(claim, { ...live, inBase: true }, now), 'KI-004 is in origin/main')
  assert.match(
    staleReason(claim, { ...live, branchExists: false }, now),
    /branch fix\/x no longer exists/,
  )
  const old = { ...claim, claimedAt: new Date(now - 31 * DAY_MS).toISOString() }
  assert.match(staleReason(old, live, now), /more than 30 days ago/)
  assert.match(staleReason({ ...claim, claimedAt: 'garbage' }, live, now), /more than 30 days ago/)
})

test('claims from two checkouts of one repository take consecutive IDs and record their owner', (t) => {
  const { clone, claims } = world(t)
  const first = clone('first', 'fix/first')
  const second = clone('second', 'fix/second')

  assert.equal(claim(first, 'First subject', ['--agent', 'Agent A']), 'KI-002')
  assert.equal(claim(second, 'Second subject'), 'KI-003')

  const stored = storedClaims(claims)
  assert.deepEqual(
    stored.map((item) => [item.id, item.subject, item.branch, item.base, item.agent]),
    [
      ['KI-002', 'First subject', 'fix/first', 'origin/main', 'Agent A'],
      ['KI-003', 'Second subject', 'fix/second', 'origin/main', null],
    ],
  )
  assert.equal(stored[0].worktree, git(first, 'rev-parse', '--show-toplevel'))
  assert.ok(Date.parse(stored[0].claimedAt) <= Date.now())
  const listed = run(['list', '--base', 'origin/main'], first)
  assert.match(listed, /KI-002 {2}First subject/)
  assert.match(listed, /fix\/second at .*\(live\)/)
})

test('an entry already in this checkout counts as used', (t) => {
  const { clone } = world(t)
  const dir = clone('local', 'fix/local')
  writeFileSync(join(dir, 'docs/known-issues/KI-002.md'), entryText('Unclaimed local'))

  assert.equal(claim(dir, 'After the local one'), 'KI-003')
})

test('a claim merged into the base is dropped, and the next claim goes above it', (t) => {
  const { seed, clone, claims } = world(t)
  const first = clone('first', 'fix/first')
  const second = clone('second', 'fix/second')
  claim(first, 'Merges first')
  writeFileSync(join(seed, 'docs/known-issues/KI-002.md'), entryText('Merges first'))
  git(seed, 'add', '.')
  git(seed, 'commit', '--quiet', '-m', 'merge KI-002')
  git(seed, 'push', '--quiet', 'origin', 'HEAD:main')

  assert.equal(claim(second, 'After the merge'), 'KI-003')
  assert.deepEqual(
    storedClaims(claims).map((item) => item.id),
    ['KI-003'],
  )
})

test('a claim whose branch is gone is reclaimed', (t) => {
  const { clone, claims } = world(t)
  const first = clone('first', 'fix/abandoned')
  claim(first, 'Abandoned')
  git(first, 'switch', '--quiet', 'main')
  git(first, 'branch', '--quiet', '-D', 'fix/abandoned')
  git(first, 'switch', '--quiet', '-c', 'fix/next')

  assert.match(
    run(['list', '--base', 'origin/main'], first),
    /stale: branch fix\/abandoned no longer exists/,
  )
  assert.equal(claim(first, 'Takes its place'), 'KI-002')
  assert.deepEqual(
    storedClaims(claims).map((item) => [item.id, item.branch]),
    [['KI-002', 'fix/next']],
  )
})

test('prune drops stale claims and keeps live ones', (t) => {
  const { clone, claims } = world(t)
  const kept = clone('kept', 'fix/kept')
  const gone = clone('gone', 'fix/gone')
  claim(kept, 'Kept')
  claim(gone, 'Gone')
  rmSync(gone, { recursive: true, force: true })

  assert.match(run(['prune', '--base', 'origin/main'], kept), /Pruned KI-003: branch fix\/gone/)
  assert.deepEqual(
    storedClaims(claims).map((item) => item.id),
    ['KI-002'],
  )
})

test('a claim is released by its own branch, or by another with --force', (t) => {
  const { clone, claims } = world(t)
  const owner = clone('owner', 'fix/owner')
  const other = clone('other', 'fix/other')
  claim(owner, 'Owned')

  assert.throws(() => run(['release', 'KI-002'], other), /claimed by branch fix\/owner/)
  assert.equal(run(['release', 'KI-002'], owner), 'Released KI-002.\n')
  claim(owner, 'Owned again')
  assert.equal(run(['release', 'KI-002', '--force'], other), 'Released KI-002.\n')
  assert.deepEqual(storedClaims(claims), [])
})

test('a claim needs a subject and a branch', (t) => {
  const { clone } = world(t)
  const dir = clone('bare', 'fix/bare')

  assert.throws(() => run(['claim', '--base', 'origin/main'], dir), /--subject is required/)
  git(dir, 'switch', '--quiet', '--detach')
  assert.throws(() => claim(dir, 'Detached'), /not a detached HEAD/)
})

test('claims made at the same moment all get different IDs', async (t) => {
  const { clone, claims } = world(t)
  const dirs = [1, 2, 3, 4, 5, 6].map((index) => clone(`c${index}`, `fix/c${index}`))

  const ids = await Promise.all(
    dirs.map(
      (dir, index) =>
        new Promise((resolveId, reject) => {
          const child = spawn(
            process.execPath,
            [
              CLI,
              'claim',
              '--subject',
              `Concurrent ${index}`,
              '--base',
              'origin/main',
              '--no-fetch',
            ],
            { cwd: dir, env: process.env },
          )
          let out = ''
          let err = ''
          child.stdout.on('data', (bytes) => (out += bytes))
          child.stderr.on('data', (bytes) => (err += bytes))
          child.on('error', reject)
          child.on('exit', (code) => (code === 0 ? resolveId(out.trim()) : reject(new Error(err))))
        }),
    ),
  )

  assert.deepEqual([...ids].sort(), ['KI-002', 'KI-003', 'KI-004', 'KI-005', 'KI-006', 'KI-007'])
  assert.equal(storedClaims(claims).length, 6)
  assert.equal(existsSync(`${claims}.lock`), false)
})

test('a lock left by a process that died is taken over', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'known-issue-lock-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const lock = join(dir, 'claims.json.lock')
  writeFileSync(lock, '999999\n')
  const old = new Date(Date.now() - 60_000)
  utimesSync(lock, old, old)

  assert.equal(
    withLock(lock, () => 'ran'),
    'ran',
  )
  assert.equal(existsSync(lock), false)
})
