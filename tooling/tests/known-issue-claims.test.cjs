'use strict'

const assert = require('node:assert/strict')
const { spawn, spawnSync } = require('node:child_process')
const {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { pathToFileURL } = require('node:url')
const test = require('node:test')

const { claimState, nextId, normalizeRemote, run, withLock } = require('../known-issues/claim.cjs')

const CLI = resolve(__dirname, '../known-issues/claim.cjs')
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
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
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
  return { root, origin, seed, clone, mergeEntry, claims }
}

function claim(dir, subject, extra = []) {
  return run(['claim', '--subject', subject, '--base', 'origin/main', ...extra], dir).trim()
}

function reclaim(dir, id, subject) {
  return run(['reclaim', id, '--subject', subject, '--base', 'origin/main'], dir).trim()
}

function stored(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

/** Deletes `branch` locally, leaving `dir` on a new branch. */
function dropBranch(dir, branch, next) {
  git(dir, 'switch', '--quiet', 'main')
  git(dir, 'branch', '--quiet', '-D', branch)
  git(dir, 'switch', '--quiet', '-c', next)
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

test('a claim is live while its branch or entry may still be in use, and merged once in the base', () => {
  const claimed = { id: 'KI-004', branch: 'fix/x' }
  const facts = { base: 'origin/main', inBase: false, branch: 'yes', entryInWorktree: false }

  assert.equal(claimState(claimed, facts).state, 'live')
  assert.equal(claimState(claimed, { ...facts, branch: 'unknown' }).state, 'live')
  assert.equal(claimState(claimed, { ...facts, branch: 'no', entryInWorktree: true }).state, 'live')
  assert.deepEqual(claimState(claimed, { ...facts, branch: 'no' }), {
    state: 'stale',
    reason: 'branch fix/x no longer exists and its worktree has no KI-004 entry',
  })
  assert.deepEqual(claimState(claimed, { ...facts, inBase: true }), {
    state: 'merged',
    reason: 'KI-004 is in origin/main',
  })
})

test('claims from two checkouts of one repository take consecutive IDs and record their owner', (t) => {
  const { clone, claims } = world(t)
  const first = clone('first', 'fix/first')
  const second = clone('second', 'fix/second')

  assert.equal(claim(first, 'First subject', ['--agent', 'Agent A']), 'KI-002')
  assert.equal(claim(second, 'Second subject'), 'KI-003')

  const state = stored(claims)
  assert.deepEqual(
    state.claims.map((item) => [item.id, item.subject, item.branch, item.base, item.agent]),
    [
      ['KI-002', 'First subject', 'fix/first', 'origin/main', 'Agent A'],
      ['KI-003', 'Second subject', 'fix/second', 'origin/main', null],
    ],
  )
  assert.equal(state.claims[0].worktree, first)
  assert.deepEqual(Object.values(state.highest), [3])
  const listed = run(['list', '--base', 'origin/main'], first)
  assert.match(listed, /Highest ID issued for .*: KI-003/)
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

test('IDs only go up, even once every claim is released or pruned', (t) => {
  const { clone, mergeEntry, claims } = world(t)
  const lagging = clone('lagging', 'fix/lagging')
  const first = clone('first', 'fix/first')
  claim(first, 'Merges')
  mergeEntry('KI-002', 'Merges')
  assert.match(run(['prune', '--base', 'origin/main'], first), /Pruned KI-002 \(merged\)/)
  assert.deepEqual(stored(claims).claims, [])

  assert.equal(claim(lagging, 'From an older base', ['--no-fetch']), 'KI-003')
  run(['release', 'KI-003'], lagging)
  assert.equal(claim(lagging, 'After a release', ['--no-fetch']), 'KI-004')
})

test('a stale claim keeps its ID until it is reclaimed', (t) => {
  const { clone, claims } = world(t)
  const dir = clone('first', 'fix/abandoned')
  claim(dir, 'Abandoned')
  dropBranch(dir, 'fix/abandoned', 'fix/next')

  assert.match(
    run(['list', '--base', 'origin/main'], dir),
    /stale: branch fix\/abandoned no longer exists/,
  )
  assert.equal(claim(dir, 'Does not reuse it'), 'KI-003')
  assert.equal(reclaim(dir, 'KI-002', 'Takes it over'), 'KI-002')
  assert.deepEqual(
    stored(claims).claims.map((item) => [item.id, item.branch, item.subject]),
    [
      ['KI-003', 'fix/next', 'Does not reuse it'],
      ['KI-002', 'fix/next', 'Takes it over'],
    ],
  )
})

test('reclaim refuses a live or merged claim and an ID nobody claimed', (t) => {
  const { clone, mergeEntry } = world(t)
  const owner = clone('owner', 'fix/owner')
  const other = clone('other', 'fix/other')
  claim(owner, 'Live')
  claim(owner, 'Merges')
  mergeEntry('KI-003', 'Merges')

  assert.throws(() => reclaim(other, 'KI-002', 'x'), /KI-002 is live/)
  assert.throws(() => reclaim(other, 'KI-003', 'x'), /KI-003 is in use: KI-003 is in origin\/main/)
  assert.throws(() => reclaim(other, 'KI-009', 'x'), /KI-009 has no claim to reclaim/)
})

test('reclaim asks the remote, not the remote-tracking refs, whether a pushed branch is gone', (t) => {
  const { clone, seed } = world(t)
  const owner = clone('owner', 'fix/pushed')
  const other = clone('other', 'fix/other')
  claim(owner, 'Pushed')
  git(owner, 'push', '--quiet', '-u', 'origin', 'fix/pushed')
  dropBranch(owner, 'fix/pushed', 'fix/elsewhere')

  // The remote branch still exists though the claimant's tracking ref is gone.
  git(owner, 'branch', '--quiet', '-dr', 'origin/fix/pushed')
  assert.throws(() => reclaim(other, 'KI-002', 'x'), /KI-002 is live/)

  // Deleted on the remote, its tracking ref left behind keeps `list` cautious, but not reclaim.
  git(owner, 'fetch', '--quiet', 'origin')
  git(seed, 'push', '--quiet', 'origin', '--delete', 'fix/pushed')
  assert.match(run(['list', '--base', 'origin/main'], other), /KI-002 .*\n.*\(live\)/)
  assert.equal(reclaim(other, 'KI-002', 'Taken over'), 'KI-002')
})

test("reclaim asks the remote even once the claimant's clone is gone", (t) => {
  const { clone, seed } = world(t)
  const owner = clone('owner', 'fix/pushed')
  const other = clone('other', 'fix/other')
  claim(owner, 'Pushed, then the clone deleted')
  git(owner, 'push', '--quiet', 'origin', 'fix/pushed')
  rmSync(owner, { recursive: true, force: true })

  assert.throws(() => reclaim(other, 'KI-002', 'x'), /KI-002 is live/)
  git(seed, 'push', '--quiet', 'origin', '--delete', 'fix/pushed')
  assert.equal(reclaim(other, 'KI-002', 'Taken over'), 'KI-002')
})

test('reclaim asks a local repository at the path its claims are keyed by, not a relative origin', (t) => {
  const { root, origin, clone } = world(t)
  // `../origin.git` names `real` from the linked worktree, but `origin` from the main checkout and
  // from the reclaimer, and `origin` never gets the branch.
  const real = join(root, 'a', 'origin.git')
  git(root, 'clone', '--quiet', '--bare', origin, real)
  const main = clone('main', 'fix/main')
  git(main, 'remote', 'set-url', 'origin', '../origin.git')
  const linked = join(root, 'a', 'linked')
  git(main, 'worktree', 'add', '--quiet', '-b', 'fix/relative', linked)
  claim(linked, 'Relative origin')
  git(linked, 'push', '--quiet', 'origin', 'fix/relative')
  git(main, 'worktree', 'remove', linked)
  git(main, 'branch', '--quiet', '-D', 'fix/relative')
  const other = clone('other', 'fix/other', pathToFileURL(real).href)
  // A rewrite of the bare path, which the reclaimer's own file URL does not match, must not
  // redirect the lookup either.
  git(other, 'config', `url.${origin}.insteadOf`, real)

  assert.throws(() => reclaim(other, 'KI-002', 'x'), /KI-002 is live/)
  git(root, '--git-dir', real, 'branch', '--quiet', '-D', 'fix/relative')
  assert.equal(reclaim(other, 'KI-002', 'Taken over'), 'KI-002')
})

test('a claim on a renamed branch stays live while its worktree has the entry', (t) => {
  const { clone } = world(t)
  const dir = clone('renamed', 'fix/old-name')
  claim(dir, 'Renamed')
  writeFileSync(join(dir, 'docs/known-issues/KI-002.md'), entryText('Renamed'))
  git(dir, 'branch', '--quiet', '-m', 'fix/new-name')
  const other = clone('other', 'fix/other')

  assert.match(run(['list', '--base', 'origin/main'], other), /KI-002 .*\n.*\(live\)/)
  assert.throws(() => reclaim(other, 'KI-002', 'x'), /KI-002 is live/)
})

test('prune drops merged and stale claims and keeps live ones', (t) => {
  const { clone, mergeEntry, claims } = world(t)
  const kept = clone('kept', 'fix/kept')
  const gone = clone('gone', 'fix/gone')
  claim(kept, 'Kept')
  claim(gone, 'Gone')
  claim(kept, 'Merged')
  mergeEntry('KI-004', 'Merged')
  rmSync(gone, { recursive: true, force: true })

  const pruned = run(['prune', '--base', 'origin/main'], kept)
  assert.match(pruned, /Pruned KI-003 \(stale\): branch fix\/gone/)
  assert.match(pruned, /Pruned KI-004 \(merged\)/)
  assert.deepEqual(
    stored(claims).claims.map((item) => item.id),
    ['KI-002'],
  )
  assert.equal(claim(kept, 'Next'), 'KI-005')
})

test('only the claiming worktree releases a claim without --force', (t) => {
  const { clone, claims } = world(t)
  const owner = clone('owner', 'fix/same')
  const namesake = clone('namesake', 'fix/same')
  claim(owner, 'Owned')

  assert.throws(() => run(['release', 'KI-002'], namesake), /claimed by branch fix\/same at /)
  assert.equal(run(['release', 'KI-002'], owner), 'Released KI-002.\n')
  claim(owner, 'Owned again')
  assert.equal(run(['release', 'KI-003', '--force'], namesake), 'Released KI-003.\n')
  assert.deepEqual(stored(claims).claims, [])
})

test('a linked worktree that replaces the claimant cannot release its claim without --force', (t) => {
  const { root, clone } = world(t)
  const main = clone('main', 'fix/main')
  const first = join(root, 'first-worktree')
  git(main, 'worktree', 'add', '--quiet', '-b', 'fix/linked', first)
  claim(first, 'From a linked worktree')
  git(main, 'worktree', 'remove', first)
  const second = join(root, 'second-worktree')
  git(main, 'worktree', 'add', '--quiet', second, 'fix/linked')

  assert.throws(() => run(['release', 'KI-002'], second), /claimed by branch fix\/linked at /)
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
  assert.equal(stored(claims).claims.length, 6)
  assert.equal(existsSync(`${claims}.lock`), false)
})

test('a lock left by a process that has exited is refused until unlock removes it', (t) => {
  const { clone, claims } = world(t)
  const dir = clone('locked', 'fix/locked')
  mkdirSync(join(claims, '..'), { recursive: true })
  writeFileSync(`${claims}.lock`, `${deadPid()} dead-token\n`)

  assert.throws(
    () => claim(dir, 'Blocked'),
    /known_issue_claims_lock_abandoned: .* run `pnpm known-issues:claim unlock`/,
  )
  assert.match(run(['unlock'], dir), /Removed the lock left by pid \d+/)
  assert.equal(claim(dir, 'Unblocked'), 'KI-002')
})

test('a lock whose pid now belongs to a later process is refused until unlock removes it', (t) => {
  const { clone, claims } = world(t)
  const dir = clone('reused', 'fix/reused')
  mkdirSync(join(claims, '..'), { recursive: true })
  // This process is running, but started long after the lock was written.
  writeFileSync(`${claims}.lock`, `${process.pid} old-token\n`)
  const written = new Date('2000-01-01T00:00:00Z')
  utimesSync(`${claims}.lock`, written, written)

  assert.throws(() => claim(dir, 'Blocked'), /known_issue_claims_lock_abandoned/)
  assert.match(run(['unlock'], dir), /Removed the lock left by pid \d+/)
  assert.equal(claim(dir, 'Unblocked'), 'KI-002')
})

test('unlock removes a lock with no holder written in it', (t) => {
  const { clone, claims } = world(t)
  const dir = clone('empty-lock', 'fix/empty-lock')
  mkdirSync(join(claims, '..'), { recursive: true })
  writeFileSync(`${claims}.lock`, '')

  assert.throws(() => claim(dir, 'Blocked'), /known_issue_claims_lock_abandoned/)
  run(['unlock'], dir)
  assert.equal(existsSync(`${claims}.lock`), false)
})

test('unlock refuses a lock whose process is still running', (t) => {
  const { clone, claims } = world(t)
  const dir = clone('live-lock', 'fix/live-lock')
  mkdirSync(join(claims, '..'), { recursive: true })
  writeFileSync(`${claims}.lock`, `${process.pid} live-token\n`)

  assert.throws(() => run(['unlock'], dir), /is still running/)
  assert.equal(readFileSync(`${claims}.lock`, 'utf8'), `${process.pid} live-token\n`)
})

test('a lock held by a live process is waited for', (t) => {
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
