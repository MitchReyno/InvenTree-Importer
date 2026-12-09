#!/usr/bin/env node
// Reserves known-issue IDs for every checkout and agent on this machine, through one claims file
// under the user's ~/.agents, so two sessions never take the same ID and meet as an add/add
// conflict later. IDs only go up: the file keeps the highest ID issued for each repository, and
// an ID is issued again only through `reclaim`. docs/KNOWN_ISSUES.md describes the lifecycle.
//
// Usage: node tooling/known-issues/claim.cjs claim --subject <text> [--base <ref>] [--no-fetch] [--agent <name>]
//        node tooling/known-issues/claim.cjs reclaim <KI-###> --subject <text> [--base <ref>] [--agent <name>]
//        node tooling/known-issues/claim.cjs list [--base <ref>]
//        node tooling/known-issues/claim.cjs release <KI-###> [--force]
//        node tooling/known-issues/claim.cjs prune [--base <ref>] [--no-fetch]
//        node tooling/known-issues/claim.cjs unlock
'use strict'

const { spawnSync } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const {
  closeSync,
  existsSync,
  fstatSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} = require('node:fs')
const { homedir } = require('node:os')
const { dirname, isAbsolute, join, resolve } = require('node:path')
const { fileURLToPath } = require('node:url')
const { parseArgs } = require('node:util')

const { ENTRIES, parseRegister, readRegister } = require('./register.cjs')

const CLAIMS_VERSION = 3
const LOCK_WAIT_MS = 10_000
const LOCK_RETRY_MS = 50
const PID_START_SLACK_S = 2
// `main` is the integration trunk. `interactive-app` was the trunk until it merged (#32).
const DEFAULT_BASES = ['origin/main']

function claimsFile() {
  return (
    process.env.KNOWN_ISSUE_CLAIMS_FILE || join(homedir(), '.agents', 'known-issue-claims.json')
  )
}

function lockFile() {
  return `${claimsFile()}.lock`
}

function formatId(number) {
  return `KI-${String(number).padStart(3, '0')}`
}

function idNumber(id) {
  const match = /^KI-(\d{3,})$/.exec(id)
  return match ? Number(match[1]) : undefined
}

function realOrResolved(path) {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

/**
 * One key per repository for an `origin` URL: `host/owner/repo` for a network remote in https,
 * ssh or scp form, and the real path for a local one, given as a path or a `file://` URL.
 */
// TODO(KI-052): ssh host aliases and scp URLs without a user key the same repository differently.
function normalizeRemote(url, root = process.cwd()) {
  const trimmed = url.trim().replace(/\/$/, '')
  if (trimmed.startsWith('file://')) {
    return realOrResolved(fileURLToPath(trimmed))
  }
  if (isAbsolute(trimmed) || trimmed.startsWith('.')) {
    return realOrResolved(resolve(root, trimmed))
  }
  const bare = trimmed.replace(/\.git$/, '')
  const scp = /^[^@/]+@([^:/]+):(.+)$/.exec(bare)
  if (scp) {
    return `${scp[1]}/${scp[2]}`.toLowerCase()
  }
  try {
    const parsed = new URL(bare)
    return `${parsed.hostname}${parsed.pathname}`.toLowerCase()
  } catch {
    return realOrResolved(resolve(root, trimmed))
  }
}

/** The ID one above every ID already issued or in use. */
function nextId(usedNumbers) {
  return formatId(Math.max(0, ...usedNumbers) + 1)
}

/**
 * A claim's state: `merged` once the base has its ID, `stale` once nothing can still add its
 * entry, otherwise `live`. `facts` holds whether the base has the ID, whether the claim's branch
 * exists (`yes`, `no` or `unknown`), and whether its worktree has the entry file. A wrong verdict
 * cannot issue an ID twice: only `reclaim` issues one again, and it rechecks the remote first.
 */
function claimState(claim, facts) {
  if (facts.inBase) {
    return { state: 'merged', reason: `${claim.id} is in ${facts.base}` }
  }
  // TODO(KI-051): a claim whose branch was renamed before its entry was written counts as stale.
  if (facts.branch !== 'no' || facts.entryInWorktree) {
    return { state: 'live' }
  }
  return {
    state: 'stale',
    reason: `branch ${claim.branch} no longer exists and its worktree has no ${claim.id} entry`,
  }
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function processAlive(pid) {
  // pid 0 or below would signal a process group, not one process.
  if (!Number.isInteger(pid) || pid <= 0) {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    return error.code === 'EPERM'
  }
}

/** How long `pid` has run, in whole seconds, from `ps`; undefined when `ps` cannot say. */
function processAgeSeconds(pid) {
  const result = spawnSync('ps', ['-o', 'etime=', '-p', String(pid)], { encoding: 'utf8' })
  const match = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec((result.stdout ?? '').trim())
  if (result.status !== 0 || !match) {
    return undefined
  }
  const [days, hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0))
  return ((days * 24 + hours) * 60 + minutes) * 60 + seconds
}

/**
 * Whether the lock's holder still runs. A pid that is alive but started more than
 * PID_START_SLACK_S after the lock was written is a later process reusing the pid, so the holder
 * has exited. When `ps` cannot say, the
 * holder counts as running.
 */
function holderRunning(holder) {
  if (!processAlive(holder.pid)) {
    return false
  }
  // Read before `ps` runs, so a pause after it cannot make the start look later than it was.
  const now = Date.now()
  const age = processAgeSeconds(holder.pid)
  if (age === undefined) {
    return true
  }
  // `ps` rounds the age down to a second; one more second covers clock granularity.
  // TODO(KI-055): a wall-clock step while the lock is held makes a live holder look reused.
  const earliestStart = now - (age + PID_START_SLACK_S) * 1000
  return earliestStart <= holder.writtenAt
}

/** The lock's pid, token and the time it was written, read through one handle. */
function readLock(path) {
  let handle
  try {
    handle = openSync(path, 'r')
  } catch (error) {
    if (error.code === 'ENOENT') {
      return undefined
    }
    throw error
  }
  try {
    const [pid, token] = readFileSync(handle, 'utf8').trim().split(' ')
    return { pid: Number(pid), token, writtenAt: fstatSync(handle).mtimeMs }
  } finally {
    closeSync(handle)
  }
}

/** Writes `text` to a new file beside `path` and links it to `path`, which must not exist yet. */
function publishExclusive(path, text) {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  writeFileSync(temporary, text, { flag: 'wx', mode: 0o600 })
  try {
    linkSync(temporary, path)
  } finally {
    unlinkSync(temporary)
  }
}

/**
 * Runs `fn` while holding the lock file, which appears whole with this process's pid and a token.
 * A lock whose process has died is never taken over automatically: `unlock` removes it.
 */
function withLock(lockPath, fn) {
  mkdirSync(dirname(lockPath), { recursive: true })
  const token = randomUUID()
  const deadline = Date.now() + LOCK_WAIT_MS
  for (;;) {
    try {
      publishExclusive(lockPath, `${process.pid} ${token}\n`)
      break
    } catch (error) {
      if (error.code !== 'EEXIST') {
        throw error
      }
    }
    const holder = readLock(lockPath)
    if (holder && !holderRunning(holder)) {
      throw new Error(
        `known_issue_claims_lock_abandoned: ${lockPath} was left by pid ${holder.pid}, which has exited; run \`pnpm known-issues:claim unlock\``,
      )
    }
    if (Date.now() > deadline) {
      throw new Error(`known_issue_claims_locked: ${lockPath} is still held by pid ${holder?.pid}`)
    }
    sleep(LOCK_RETRY_MS)
  }
  try {
    return fn()
  } finally {
    if (readLock(lockPath)?.token === token) {
      unlinkSync(lockPath)
    }
  }
}

/** Removes a lock whose process has exited; a live holder's lock is refused. */
function unlockCommand() {
  const path = lockFile()
  const holder = readLock(path)
  if (!holder) {
    return 'No lock.\n'
  }
  if (holderRunning(holder)) {
    throw new Error(`${path} is held by pid ${holder.pid}, which is still running`)
  }
  // Moved aside first, so a lock taken since the check is put back instead of deleted.
  // TODO(KI-050): a second concurrent unlock can delete a live claimer's lock if the put-back fails.
  const aside = `${path}.${process.pid}.${randomUUID()}.removed`
  renameSync(path, aside)
  if (readLock(aside)?.token !== holder.token) {
    try {
      linkSync(aside, path)
    } finally {
      unlinkSync(aside)
    }
    throw new Error(`${path} was taken by another process meanwhile; it is left in place`)
  }
  unlinkSync(aside)
  return `Removed the lock left by pid ${holder.pid}.\n`
}

function readState(path) {
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { highest: {}, claims: [] }
    }
    throw error
  }
  const parsed = JSON.parse(text)
  if (parsed.version !== CLAIMS_VERSION || !Array.isArray(parsed.claims) || !parsed.highest) {
    throw new Error(`${path}: not a version ${CLAIMS_VERSION} claims file`)
  }
  return { highest: parsed.highest, claims: parsed.claims }
}

/** Replaces the claims file in one rename, so a reader never sees half a write. */
function writeState(path, { highest, claims }) {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  const handle = openSync(temporary, 'w', 0o600)
  try {
    const text = JSON.stringify({ version: CLAIMS_VERSION, highest, claims }, null, 2)
    writeFileSync(handle, `${text}\n`)
  } finally {
    closeSync(handle)
  }
  renameSync(temporary, path)
}

function git(args, options = {}) {
  const result = spawnSync('git', args, { encoding: 'utf8', ...options })
  return { status: result.status, out: (result.stdout ?? '').trim(), err: result.stderr ?? '' }
}

function requireGit(args, options) {
  const result = git(args, options)
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.err}`)
  }
  return result.out
}

/** The checkout this command runs in: its root, shared git directory, branch and repository. */
function checkout(cwd) {
  const root = realOrResolved(requireGit(['rev-parse', '--show-toplevel'], { cwd }))
  const commonDir = requireGit(['rev-parse', '--git-common-dir'], { cwd: root })
  const gitDir = realOrResolved(resolve(root, commonDir))
  const branch = git(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: root }).out
  const remote = git(['remote', 'get-url', 'origin'], { cwd: root })
  const repository = remote.status === 0 ? normalizeRemote(remote.out, root) : gitDir
  return { root, gitDir, branch, repository }
}

function refExists(root, ref) {
  return git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: root }).status === 0
}

function defaultBase(root) {
  const base = DEFAULT_BASES.find((ref) => refExists(root, ref))
  if (!base) {
    throw new Error(`no base ref found; pass --base (tried ${DEFAULT_BASES.join(', ')})`)
  }
  return base
}

/** Updates the base's remote-tracking ref, so entries merged elsewhere count. */
function fetchBase(root, base) {
  const [remote, ...rest] = base.split('/')
  if (!rest.length) {
    return
  }
  requireGit(['fetch', '--quiet', remote, rest.join('/')], { cwd: root })
}

/** The entry numbers in the register at `ref`; a base without the register has none. */
function numbersAt(root, ref) {
  if (!refExists(root, ref)) {
    throw new Error(`base ${ref} does not exist; fetch it or pass --base`)
  }
  const listed = requireGit(['ls-tree', '--full-tree', '--name-only', ref, '--', `${ENTRIES}/`], {
    cwd: root,
  })
  return listed
    .split('\n')
    .map((path) => /\/KI-(\d{3,})\.md$/.exec(path))
    .filter(Boolean)
    .map((match) => Number(match[1]))
}

function localNumbers(root) {
  return [...parseRegister(readRegister(root)).entries.values()].map((entry) => entry.number)
}

/** A `rev-parse --verify --quiet` of `ref` in `gitDir`: `yes`, `no` or `unknown`. */
function refState({ gitDir }, ref) {
  const result = git(['--git-dir', gitDir, 'rev-parse', '--verify', '--quiet', ref])
  if (result.status === 0) {
    return 'yes'
  }
  return result.status === 1 ? 'no' : 'unknown'
}

/** The git directory of a local repository keyed by its real path: bare, or with a `.git` inside. */
function localGitDir(path) {
  const dotGit = join(path, '.git')
  return existsSync(dotGit) ? dotGit : path
}

/**
 * Asks the remote whether the claim's branch exists. A local repository is read at the real path
 * its claims are keyed by, with no working directory or URL rewriting that could name another
 * repository. A network one is asked through the claimant's `origin` while its git directory
 * exists, otherwise through the `origin` of the checkout at `root`, which has the same repository.
 */
function remoteBranchState(claim, hasGitDir, root) {
  if (isAbsolute(claim.repository)) {
    const gitDir = localGitDir(claim.repository)
    return refState({ gitDir }, `refs/heads/${claim.branch}`)
  }
  const where = hasGitDir ? ['--git-dir', claim.gitDir] : []
  const result = git([...where, 'ls-remote', '--exit-code', '--heads', 'origin', claim.branch], {
    cwd: root,
  })
  if (result.status === 0) {
    return 'yes'
  }
  // ls-remote --exit-code returns 2 when nothing matches.
  return result.status === 2 ? 'no' : 'unknown'
}

/**
 * Whether the claim's branch exists: `yes`, `no`, or `unknown` when git cannot tell. With
 * `remoteFrom`, the remote itself is asked, through that checkout once the claim's own git
 * directory is gone; otherwise the claim's remote-tracking ref stands in for it.
 */
function branchState(claim, { remoteFrom } = {}) {
  const hasGitDir = existsSync(claim.gitDir)
  if (hasGitDir) {
    const local = refState(claim, `refs/heads/${claim.branch}`)
    if (local !== 'no') {
      return local
    }
  }
  if (remoteFrom) {
    return remoteBranchState(claim, hasGitDir, remoteFrom)
  }
  if (!hasGitDir) {
    return 'no'
  }
  return refState(claim, `refs/remotes/origin/${claim.branch}`)
}

function entryInWorktree(claim) {
  return existsSync(join(claim.worktree, ENTRIES, `${claim.id}.md`))
}

function assessOne(claim, inBase, base, options) {
  const facts = {
    base,
    inBase: inBase.has(idNumber(claim.id)),
    branch: branchState(claim, options),
    entryInWorktree: entryInWorktree(claim),
  }
  return { claim, ...claimState(claim, facts) }
}

/** Each claim for `repository` with its state. */
function assess(claims, repository, baseNumbers, base) {
  const inBase = new Set(baseNumbers)
  return claims
    .filter((claim) => claim.repository === repository)
    .map((claim) => assessOne(claim, inBase, base, {}))
}

function newClaim(here, id, options, base) {
  return {
    repository: here.repository,
    id,
    subject: options.subject.trim(),
    branch: here.branch,
    worktree: here.root,
    gitDir: here.gitDir,
    base,
    agent: options.agent ?? null,
    claimedAt: new Date().toISOString(),
  }
}

function requireClaimant(here, options) {
  if (!here.branch) {
    throw new Error(
      'claim from a branch, not a detached HEAD: finish any rebase first, since the claim is kept while its branch exists',
    )
  }
  if (!options.subject?.trim()) {
    throw new Error('--subject is required: one line saying what the entry is about')
  }
}

function claimCommand(here, options) {
  requireClaimant(here, options)
  const base = options.base ?? defaultBase(here.root)
  if (options.fetch) {
    fetchBase(here.root, base)
  }
  const path = claimsFile()
  return withLock(lockFile(), () => {
    const state = readState(path)
    const claimed = state.claims
      .filter((claim) => claim.repository === here.repository)
      .map((claim) => idNumber(claim.id))
    const highest = state.highest[here.repository] ?? 0
    const used = [highest, ...numbersAt(here.root, base), ...localNumbers(here.root), ...claimed]
    const id = nextId(used)
    writeState(path, {
      highest: { ...state.highest, [here.repository]: idNumber(id) },
      claims: [...state.claims, newClaim(here, id, options, base)],
    })
    return `${id}\n`
  })
}

/** Takes over a stale claim's ID for this branch, after asking the remote whether its branch is gone. */
function reclaimCommand(here, id, options) {
  requireClaimant(here, options)
  if (!idNumber(id ?? '')) {
    throw new Error('reclaim needs an ID such as KI-036')
  }
  const base = options.base ?? defaultBase(here.root)
  if (options.fetch) {
    fetchBase(here.root, base)
  }
  const path = claimsFile()
  return withLock(lockFile(), () => {
    const state = readState(path)
    const claim = state.claims.find((item) => item.repository === here.repository && item.id === id)
    if (!claim) {
      throw new Error(`${id} has no claim to reclaim; only a recorded stale claim can be checked`)
    }
    const inUse = new Set([...numbersAt(here.root, base), ...localNumbers(here.root)])
    const assessed = assessOne(claim, inUse, base, { remoteFrom: here.root })
    if (assessed.state !== 'stale') {
      const why = assessed.reason ? `: ${assessed.reason}` : ''
      throw new Error(`${id} is ${assessed.state === 'merged' ? 'in use' : 'live'}${why}`)
    }
    writeState(path, {
      highest: state.highest,
      claims: [...state.claims.filter((item) => item !== claim), newClaim(here, id, options, base)],
    })
    return `${id}\n`
  })
}

function describe({ claim, state, reason }) {
  const agent = claim.agent ? `, ${claim.agent}` : ''
  const owner = `${claim.branch} at ${claim.worktree}, ${claim.claimedAt}${agent}`
  const verdict = reason ? `${state}: ${reason}` : state
  return `${claim.id}  ${claim.subject}\n        ${owner} (${verdict})`
}

function listCommand(here, options) {
  const base = options.base ?? defaultBase(here.root)
  const state = readState(claimsFile())
  const assessed = assess(state.claims, here.repository, numbersAt(here.root, base), base)
  const highest = state.highest[here.repository]
  const heading = `Highest ID issued for ${here.repository}: ${highest ? formatId(highest) : 'none'}`
  const rows = assessed.sort((a, b) => idNumber(a.claim.id) - idNumber(b.claim.id)).map(describe)
  return `${[heading, ...rows].join('\n')}\n`
}

function releaseCommand(here, id, options) {
  if (!idNumber(id ?? '')) {
    throw new Error('release needs an ID such as KI-036')
  }
  const path = claimsFile()
  return withLock(lockFile(), () => {
    const state = readState(path)
    const claim = state.claims.find((item) => item.repository === here.repository && item.id === id)
    if (!claim) {
      return `${id} is not claimed.\n`
    }
    const owned = claim.branch === here.branch && claim.worktree === here.root
    if (!owned && !options.force) {
      throw new Error(
        `${id} is claimed by branch ${claim.branch} at ${claim.worktree}; pass --force to release it from here`,
      )
    }
    writeState(path, { ...state, claims: state.claims.filter((item) => item !== claim) })
    return `Released ${id}.\n`
  })
}

/** Drops merged and stale claims from the file; IDs only go up, so no ID is freed. */
function pruneCommand(here, options) {
  const base = options.base ?? defaultBase(here.root)
  if (options.fetch) {
    fetchBase(here.root, base)
  }
  const path = claimsFile()
  return withLock(lockFile(), () => {
    const state = readState(path)
    const assessed = assess(state.claims, here.repository, numbersAt(here.root, base), base)
    const dropped = assessed.filter((item) => item.state !== 'live')
    const droppedClaims = new Set(dropped.map((item) => item.claim))
    writeState(path, {
      ...state,
      claims: state.claims.filter((claim) => !droppedClaims.has(claim)),
    })
    if (!dropped.length) {
      return 'Nothing to prune.\n'
    }
    return `${dropped.map(({ claim, state: kind, reason }) => `Pruned ${claim.id} (${kind}): ${reason}`).join('\n')}\n`
  })
}

function run(args, cwd = process.cwd()) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      subject: { type: 'string' },
      base: { type: 'string' },
      agent: { type: 'string' },
      'no-fetch': { type: 'boolean' },
      force: { type: 'boolean' },
    },
  })
  const options = { ...values, fetch: !values['no-fetch'] }
  const [command = 'list', id] = positionals
  if (command === 'unlock') {
    return unlockCommand()
  }
  const here = checkout(cwd)
  switch (command) {
    case 'claim':
      return claimCommand(here, options)
    case 'reclaim':
      return reclaimCommand(here, id, options)
    case 'list':
      return listCommand(here, options)
    case 'release':
      return releaseCommand(here, id, options)
    case 'prune':
      return pruneCommand(here, options)
    default:
      throw new Error(
        `unknown command ${command}: use claim, reclaim, list, release, prune or unlock`,
      )
  }
}

if (require.main === module) {
  try {
    process.stdout.write(run(process.argv.slice(2)))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}

module.exports = { claimState, nextId, normalizeRemote, run, withLock }
