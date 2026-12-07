'use strict'

const assert = require('node:assert/strict')
const { spawn, spawnSync } = require('node:child_process')
const {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { pathToFileURL } = require('node:url')
const test = require('node:test')

const { claimState, nextId, normalizeRemote, run, withLock } = require('../known-issues/claim.cjs')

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

function tempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** A bare origin whose `main` holds KI-001, clones of it, and a claims file of their own. */
function world(t, { register = true } = {}) {
  const root = tempDir(t, 'known-issue-claims-')
  const origin = join(root, 'origin.git')
  git(root, 'init', '--quiet', '--bare', '--initial-branch=main', origin)
  const seed = join(root, 'seed')
  git(root, 'clone', '--quiet', origin, seed)
  if (register) {
    mkdirSync(join(seed, 'docs/known-issues'), { recursive: true })
    writeFileSync(join(seed, 'docs/known-issues/KI-001.md'), entryText('First'))
  } else {
    writeFileSync(join(seed, 'README.md'), 'No register yet.\n')
  }
  git(seed, 'add', '.')
  git(seed, 'commit', '--quiet', '-m', 'first commit')
  git(seed, 'push', '--quiet', 'origin', 'HEAD:main')
  const clone = (name, branch, url = origin) => {
    const dir = join(root, name)
    git(root, 'clone', '--quiet', url, dir)
    git(dir, 'switch', '--quiet', '-c', branch)
    return dir
  }
  const mergeEntry = (id, title) => {
    mkdirSync(join(seed, 'docs/known-issues'), { recursive: true })
    writeFileSync(join(seed, `docs/known-issues/${id}.md`), entryText(title))
    git(seed, 'add', '.')
    git(seed, 'commit', '--quiet', '-m', `merge ${id}`)
    git(seed, 'push', '--quiet', 'origin', 'HEAD:main')
  }
  const claims = join(root, 'agents', 'known-issue-claims.json')
  const saved = { ...process.env }
  Object.assign(process.env, GIT_ENV, { KNOWN_ISSUE_CLAIMS_FILE: claims })
  t.after(() => {
    process.env = saved
  })
  return { origin, clone, mergeEntry, claims }
}

function claim(dir, subject, extra = []) {
  return run(['claim', '--subject', subject, '--base', 'origin/main', ...extra], dir).trim()
}

function storedClaims(path) {
  return JSON.parse(readFileSync(path, 'utf8')).claims
}

/** A pid that belonged to a process that has exited. */
function deadPid() {
  return spawnSync(process.execPath, ['-e', '']).pid
}

test('remote URLs in https, ssh and scp form name the same repository', () => {
  const expected = 'github.com/owner/repo'
  assert.equal(normalizeRemote('https://github.com/Owner/Repo.git'), expected)
  assert.equal(normalizeRemote('ssh://git@github.com/Owner/Repo'), expected)
  assert.equal(normalizeRemote('git@github.com:Owner/Repo.git'), expected)
})

test('a local origin given as a path or a file URL names the same repository', (t) => {
  const dir = tempDir(t, 'known-issue-remote-')
  const expected = normalizeRemote(dir)

  assert.equal(normalizeRemote(pathToFileURL(dir).href), expected)
  assert.equal(normalizeRemote(`${dir}/`), expected)
  assert.equal(normalizeRemote('.', dir), expected)
})

test('the next ID is one above every ID in use', () => {
  assert.equal(nextId([]), 'KI-001')
  assert.equal(nextId([3, 7, 5]), 'KI-008')
  assert.equal(nextId([999]), 'KI-1000')
})

test('a claim stays live while its branch or entry may still be in use', () => {
  const now = Date.parse('2026-12-31T00:00:00Z')
  const claim = { id: 'KI-004', branch: 'fix/x', claimedAt: '2025-01-01T00:00:00Z' }
  const facts = { base: 'origin/main', inBase: false, branch: 'yes', entryInWorktree: false }

  assert.equal(claimState(claim, facts, now).state, 'live', 'an old claim on a live branch')
  assert.equal(claimState(claim, { ...facts, branch: 'unknown' }, now).state, 'live')
  assert.equal(
    claimState(claim, { ...facts, branch: 'no', entryInWorktree: true }, now).state,
    'live',
  )
  assert.deepEqual(claimState(claim, { ...facts, branch: 'no' }, now), {
    state: 'stale',
    reason: 'branch fix/x no longer exists and its worktree has no KI-004 entry',
  })
})

test('a merged claim counts for 30 days after its merge is seen', () => {
  const now = Date.parse('2026-12-31T00:00:00Z')
  const claim = { id: 'KI-004', branch: 'fix/x', claimedAt: '2026-12-01T00:00:00Z' }
  const facts = { base: 'origin/main', inBase: true, branch: 'yes', entryInWorktree: true }

  assert.deepEqual(claimState(claim, facts, now), {
    state: 'merged',
    reason: 'KI-004 is in origin/main',
  })
  const recent = { ...claim, mergedAt: new Date(now - 29 * DAY_MS).toISOString() }
  assert.equal(claimState(recent, { ...facts, inBase: false }, now).state, 'merged')
  const old = { ...claim, mergedAt: new Date(now - 31 * DAY_MS).toISOString() }
  assert.equal(claimState(old, facts, now).state, 'stale')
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

test('clones of one origin by path and by file URL share their claims', (t) => {
  const { origin, clone } = world(t)
  const byPath = clone('by-path', 'fix/path')
  const byUrl = clone('by-url', 'fix/url', pathToFileURL(origin).href)

  assert.equal(claim(byPath, 'By path'), 'KI-002')
  assert.equal(claim(byUrl, 'By URL'), 'KI-003')
})

test('an entry already in this checkout counts as used', (t) => {
  const { clone } = world(t)
  const dir = clone('local', 'fix/local')
  writeFileSync(join(dir, 'docs/known-issues/KI-002.md'), entryText('Unclaimed local'))

  assert.equal(claim(dir, 'After the local one'), 'KI-003')
})

test('a base with no register yet starts at KI-001, and a missing base is refused', (t) => {
  const { clone } = world(t, { register: false })
  const dir = clone('empty', 'fix/empty')

  assert.equal(claim(dir, 'First ever'), 'KI-001')
  assert.throws(
    () => run(['claim', '--subject', 'x', '--base', 'origin/nope', '--no-fetch'], dir),
    /base origin\/nope does not exist/,
  )
})

test('a merged claim is kept, so a checkout with an older base cannot issue its ID again', (t) => {
  const { clone, mergeEntry, claims } = world(t)
  const lagging = clone('lagging', 'fix/lagging')
  const first = clone('first', 'fix/first')
  const fresh = clone('fresh', 'fix/fresh')
  claim(first, 'Merges first')
  mergeEntry('KI-002', 'Merges first')

  assert.equal(claim(fresh, 'After the merge'), 'KI-003')
  assert.match(run(['prune', '--base', 'origin/main'], fresh), /No stale claims/)
  assert.equal(claim(lagging, 'From an older base', ['--no-fetch']), 'KI-004')
  const stored = storedClaims(claims)
  assert.deepEqual(
    stored.map((item) => [item.id, Boolean(item.mergedAt)]),
    [
      ['KI-002', true],
      ['KI-003', false],
      ['KI-004', false],
    ],
  )
})

test('a claim whose branch and entry are gone is reclaimed', (t) => {
  const { clone, claims } = world(t)
  const dir = clone('first', 'fix/abandoned')
  claim(dir, 'Abandoned')
  git(dir, 'switch', '--quiet', 'main')
  git(dir, 'branch', '--quiet', '-D', 'fix/abandoned')
  git(dir, 'switch', '--quiet', '-c', 'fix/next')

  assert.match(
    run(['list', '--base', 'origin/main'], dir),
    /stale: branch fix\/abandoned no longer exists/,
  )
  assert.equal(claim(dir, 'Takes its place'), 'KI-002')
  assert.deepEqual(
    storedClaims(claims).map((item) => [item.id, item.branch]),
    [['KI-002', 'fix/next']],
  )
})

test('a claim on a renamed branch is kept while its worktree has the entry', (t) => {
  const { clone } = world(t)
  const dir = clone('renamed', 'fix/old-name')
  assert.equal(claim(dir, 'Renamed'), 'KI-002')
  writeFileSync(join(dir, 'docs/known-issues/KI-002.md'), entryText('Renamed'))
  git(dir, 'branch', '--quiet', '-m', 'fix/new-name')
  const other = clone('other', 'fix/other')

  assert.match(run(['list', '--base', 'origin/main'], other), /KI-002 .*\n.*\(live\)/)
  assert.equal(claim(other, 'Not KI-002'), 'KI-003')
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

test('only the claiming checkout releases a claim without --force', (t) => {
  const { clone, claims } = world(t)
  const owner = clone('owner', 'fix/same')
  const namesake = clone('namesake', 'fix/same')
  claim(owner, 'Owned')

  assert.throws(() => run(['release', 'KI-002'], namesake), /claimed by branch fix\/same at /)
  assert.equal(run(['release', 'KI-002'], owner), 'Released KI-002.\n')
  claim(owner, 'Owned again')
  assert.equal(run(['release', 'KI-002', '--force'], namesake), 'Released KI-002.\n')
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

test('a lock whose process has died is taken over', (t) => {
  const lock = join(tempDir(t, 'known-issue-lock-'), 'claims.json.lock')
  writeFileSync(lock, `${deadPid()} dead-token\n`)

  assert.equal(
    withLock(lock, () => readFileSync(lock, 'utf8').split(' ')[0]),
    String(process.pid),
  )
  assert.equal(existsSync(lock), false)
})

test('a lock held by a live process is waited for, however old', (t) => {
  const lock = join(tempDir(t, 'known-issue-lock-'), 'claims.json.lock')
  // The holder writes its own lock and removes it 400 ms later.
  const holder = spawn(process.execPath, [
    '-e',
    `const fs = require('fs')
     fs.writeFileSync(${JSON.stringify(lock)}, process.pid + ' live-token\\n')
     process.stdout.write('held')
     setTimeout(() => fs.unlinkSync(${JSON.stringify(lock)}), 400)`,
  ])
  t.after(() => holder.kill('SIGKILL'))

  return new Promise((resolveTest, reject) => {
    holder.stdout.once('data', () => {
      try {
        const started = Date.now()
        withLock(lock, () => {})
        assert.ok(Date.now() - started >= 300, 'waited for the live holder')
        resolveTest()
      } catch (error) {
        reject(error)
      }
    })
  })
})

test('a holder never deletes a lock that is no longer its own', (t) => {
  const lock = join(tempDir(t, 'known-issue-lock-'), 'claims.json.lock')

  withLock(lock, () => writeFileSync(lock, `${process.pid} successor-token\n`))

  assert.equal(readFileSync(lock, 'utf8'), `${process.pid} successor-token\n`)
})
