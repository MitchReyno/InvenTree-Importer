#!/usr/bin/env node
// Reserves known-issue IDs for every checkout and agent on this machine, through one claims file
// under the user's ~/.agents, so two sessions never take the same ID and meet as an add/add
// conflict later. docs/KNOWN_ISSUES.md describes each claim's lifecycle.
//
// Usage: node tooling/known-issues/claim.cjs claim --subject <text> [--base <ref>] [--no-fetch] [--agent <name>]
//        node tooling/known-issues/claim.cjs list [--base <ref>]
//        node tooling/known-issues/claim.cjs release <KI-###> [--force]
//        node tooling/known-issues/claim.cjs prune [--base <ref>] [--no-fetch]
'use strict'

const { spawnSync } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const {
  closeSync,
  existsSync,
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

const CLAIMS_VERSION = 2
// A merged claim still counts toward the next ID this long, so a checkout whose base is older
// than the merge cannot issue the ID again.
const MERGED_KEPT_MS = 30 * 24 * 60 * 60 * 1000
const LOCK_WAIT_MS = 10_000
const LOCK_RETRY_MS = 50
const DEFAULT_BASES = ['origin/interactive-app', 'origin/main']

function claimsFile() {
  return (
    process.env.KNOWN_ISSUE_CLAIMS_FILE || join(homedir(), '.agents', 'known-issue-claims.json')
  )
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

/** The ID one above every ID the base, this checkout and the counted claims already use. */
function nextId(usedNumbers) {
  return formatId(Math.max(0, ...usedNumbers) + 1)
}

/**
 * What happens to a claim now: `live` keeps it, `merged` keeps it as a record that still counts
 * toward the next ID, and `stale` frees its ID. `facts` holds whether the base has the ID,
 * whether the claim's branch exists (`yes`, `no` or `unknown`), and whether its worktree still
 * has the entry file.
 */
function claimState(claim, facts, now) {
  if (claim.mergedAt) {
    const age = now - Date.parse(claim.mergedAt)
    return age <= MERGED_KEPT_MS
      ? { state: 'merged', reason: `counted until 30 days after ${claim.mergedAt}` }
      : { state: 'stale', reason: 'merged more than 30 days ago' }
  }
  if (facts.inBase) {
    return { state: 'merged', reason: `${claim.id} is in ${facts.base}` }
  }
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
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    return error.code === 'EPERM'
  }
}

function readLock(path) {
  try {
    const [pid, token] = readFileSync(path, 'utf8').trim().split(' ')
    return { pid: Number(pid), token }
  } catch (error) {
    if (error.code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

/**
 * Moves aside a lock whose holder has died, and deletes it if what was moved is still that
 * holder's lock. Moving first means a lock another process takes meanwhile is never deleted.
 */
function takeOverDeadLock(lockPath, dead) {
  const aside = `${lockPath}.${process.pid}.${randomUUID()}.dead`
  try {
    renameSync(lockPath, aside)
  } catch (error) {
    if (error.code === 'ENOENT') {
      return
    }
    throw error
  }
  if (readLock(aside)?.token === dead.token) {
    unlinkSync(aside)
    return
  }
  // A live holder's lock was moved: put it back unless another process has taken the lock since.
  try {
    writeFileSync(lockPath, readFileSync(aside), { flag: 'wx' })
  } catch (error) {
    if (error.code !== 'EEXIST') {
      throw error
    }
  } finally {
    unlinkSync(aside)
  }
}

/**
 * Runs `fn` while holding a lock file beside the claims file, holding this process's pid and a
 * token. Only a lock whose process has died is taken over, and the holder deletes the lock only
 * while it still holds its own token.
 */
function withLock(lockPath, fn) {
  mkdirSync(dirname(lockPath), { recursive: true })
  const token = randomUUID()
  const deadline = Date.now() + LOCK_WAIT_MS
  for (;;) {
    try {
      writeFileSync(lockPath, `${process.pid} ${token}\n`, { flag: 'wx' })
      break
    } catch (error) {
      if (error.code !== 'EEXIST') {
        throw error
      }
    }
    const holder = readLock(lockPath)
    // A lock still being written has no token yet; it is waited for like a live one.
    const dead = holder?.token && !(holder.pid > 0 && processAlive(holder.pid))
    if (dead) {
      takeOverDeadLock(lockPath, holder)
      continue
    }
    if (Date.now() > deadline) {
      throw new Error(
        `known_issue_claims_locked: ${lockPath} is held by pid ${holder?.pid}; remove it if that process is not claiming`,
      )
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

function readClaims(path) {
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') {
      return []
    }
    throw error
  }
  const parsed = JSON.parse(text)
  if (parsed.version !== CLAIMS_VERSION || !Array.isArray(parsed.claims)) {
    throw new Error(`${path}: not a version ${CLAIMS_VERSION} claims file`)
  }
  return parsed.claims
}

/** Replaces the claims file in one rename, so a reader never sees half a write. */
function writeClaims(path, claims) {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  const handle = openSync(temporary, 'w', 0o600)
  try {
    writeFileSync(handle, `${JSON.stringify({ version: CLAIMS_VERSION, claims }, null, 2)}\n`)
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
  const root = requireGit(['rev-parse', '--show-toplevel'], { cwd })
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

/** `yes` or `no` when git can tell; `unknown` keeps the claim, since a failed probe proves nothing. */
function branchState(gitDir, branch) {
  if (!existsSync(gitDir)) {
    return 'no'
  }
  let missing = 0
  for (const ref of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`]) {
    const { status } = git(['--git-dir', gitDir, 'rev-parse', '--verify', '--quiet', ref])
    if (status === 0) {
      return 'yes'
    }
    if (status === 1) {
      missing++
    }
  }
  return missing === 2 ? 'no' : 'unknown'
}

function entryInWorktree(claim) {
  return existsSync(join(claim.worktree, ENTRIES, `${claim.id}.md`))
}

/** Each claim for `repository` with its state, as `claimState` decides it. */
function assess(claims, repository, baseNumbers, base, now) {
  const inBase = new Set(baseNumbers)
  return claims
    .filter((claim) => claim.repository === repository)
    .map((claim) => {
      const open = !claim.mergedAt
      const facts = {
        base,
        inBase: inBase.has(idNumber(claim.id)),
        branch: open ? branchState(claim.gitDir, claim.branch) : 'unknown',
        entryInWorktree: open && entryInWorktree(claim),
      }
      return { claim, ...claimState(claim, facts, now) }
    })
}

/** The claims file after `assessed`: stale claims dropped, newly merged ones marked. */
function settle(claims, assessed, now) {
  const byClaim = new Map(assessed.map((item) => [item.claim, item]))
  return claims.flatMap((claim) => {
    const item = byClaim.get(claim)
    if (!item) {
      return [claim]
    }
    if (item.state === 'stale') {
      return []
    }
    if (item.state === 'merged' && !claim.mergedAt) {
      return [{ ...claim, mergedAt: new Date(now).toISOString() }]
    }
    return [claim]
  })
}

function claimCommand(here, options) {
  if (!here.branch) {
    throw new Error(
      'claim from a branch, not a detached HEAD: finish any rebase first, since the claim is kept while its branch exists',
    )
  }
  if (!options.subject?.trim()) {
    throw new Error('--subject is required: one line saying what the entry is about')
  }
  const base = options.base ?? defaultBase(here.root)
  if (options.fetch) {
    fetchBase(here.root, base)
  }
  const path = claimsFile()
  return withLock(`${path}.lock`, () => {
    const now = Date.now()
    const baseNumbers = numbersAt(here.root, base)
    const register = parseRegister(readRegister(here.root)).entries
    const local = [...register.values()].map((entry) => entry.number)
    const claims = readClaims(path)
    const kept = settle(claims, assess(claims, here.repository, baseNumbers, base, now), now)
    const counted = kept
      .filter((claim) => claim.repository === here.repository)
      .map((claim) => idNumber(claim.id))
    const id = nextId([...baseNumbers, ...local, ...counted])
    const claim = {
      repository: here.repository,
      id,
      subject: options.subject.trim(),
      branch: here.branch,
      worktree: here.root,
      gitDir: here.gitDir,
      base,
      agent: options.agent ?? null,
      claimedAt: new Date(now).toISOString(),
    }
    writeClaims(path, [...kept, claim])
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
  const claims = readClaims(claimsFile())
  const assessed = assess(claims, here.repository, numbersAt(here.root, base), base, Date.now())
  if (!assessed.length) {
    return `No claims for ${here.repository}.\n`
  }
  const rows = assessed.sort((a, b) => idNumber(a.claim.id) - idNumber(b.claim.id)).map(describe)
  return `${rows.join('\n')}\n`
}

function releaseCommand(here, id, options) {
  if (!idNumber(id ?? '')) {
    throw new Error('release needs an ID such as KI-036')
  }
  const path = claimsFile()
  return withLock(`${path}.lock`, () => {
    const claims = readClaims(path)
    const claim = claims.find((item) => item.repository === here.repository && item.id === id)
    if (!claim) {
      return `${id} is not claimed.\n`
    }
    const owned = claim.branch === here.branch && claim.gitDir === here.gitDir
    if (!owned && !options.force) {
      throw new Error(
        `${id} is claimed by branch ${claim.branch} at ${claim.worktree}; pass --force to release it from here`,
      )
    }
    writeClaims(
      path,
      claims.filter((item) => item !== claim),
    )
    return `Released ${id}.\n`
  })
}

function pruneCommand(here, options) {
  const base = options.base ?? defaultBase(here.root)
  if (options.fetch) {
    fetchBase(here.root, base)
  }
  const path = claimsFile()
  return withLock(`${path}.lock`, () => {
    const now = Date.now()
    const claims = readClaims(path)
    const assessed = assess(claims, here.repository, numbersAt(here.root, base), base, now)
    writeClaims(path, settle(claims, assessed, now))
    const lines = assessed.flatMap(({ claim, state, reason }) => {
      if (state === 'stale') {
        return [`Pruned ${claim.id}: ${reason}`]
      }
      if (state === 'merged' && !claim.mergedAt) {
        return [`Marked ${claim.id} merged: ${reason}`]
      }
      return []
    })
    return lines.length ? `${lines.join('\n')}\n` : 'No stale claims.\n'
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
  const here = checkout(cwd)
  switch (command) {
    case 'claim':
      return claimCommand(here, options)
    case 'list':
      return listCommand(here, options)
    case 'release':
      return releaseCommand(here, id, options)
    case 'prune':
      return pruneCommand(here, options)
    default:
      throw new Error(`unknown command ${command}: use claim, list, release or prune`)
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
