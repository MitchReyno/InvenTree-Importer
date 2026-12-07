#!/usr/bin/env node
// Reserves known-issue IDs for every checkout and agent on this machine, through one claims file
// under the user's ~/.agents, so two sessions never take the same ID and meet as an add/add
// conflict later.
//
// Usage: node tooling/known-issues/claim.cjs claim --subject <text> [--base <ref>] [--no-fetch] [--agent <name>]
//        node tooling/known-issues/claim.cjs list [--base <ref>]
//        node tooling/known-issues/claim.cjs release <KI-###> [--force]
//        node tooling/known-issues/claim.cjs prune [--base <ref>]
'use strict'

const { spawnSync } = require('node:child_process')
const {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} = require('node:fs')
const { homedir } = require('node:os')
const { dirname, join, resolve } = require('node:path')
const { parseArgs } = require('node:util')

const { ENTRIES, parseRegister, readRegister } = require('./register.cjs')

const CLAIMS_VERSION = 1
// A claim older than this is stale even if its branch is still there.
const CLAIM_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
// A lock held this long belongs to a process that died while holding it.
const LOCK_STALE_MS = 30_000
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

/** `host/owner/repo` for an `origin` URL in https, ssh or scp form, so every checkout agrees. */
function normalizeRemote(url) {
  const trimmed = url
    .trim()
    .replace(/\.git$/, '')
    .replace(/\/$/, '')
  const scp = /^[^@/]+@([^:/]+):(.+)$/.exec(trimmed)
  if (scp) {
    return `${scp[1]}/${scp[2]}`.toLowerCase()
  }
  try {
    const parsed = new URL(trimmed)
    return `${parsed.hostname}${parsed.pathname}`.toLowerCase()
  } catch {
    return trimmed
  }
}

/** The ID one above every ID the base, this checkout and the live claims already use. */
function nextId(usedNumbers) {
  return formatId(Math.max(0, ...usedNumbers) + 1)
}

/**
 * Why a claim may be reclaimed, or undefined while it is live. `facts` says whether the base
 * register holds the ID and whether the claim's branch still exists locally or on the remote.
 */
function staleReason(claim, facts, now) {
  if (facts.inBase) {
    return `${claim.id} is in ${facts.base}`
  }
  if (!facts.branchExists) {
    return `branch ${claim.branch} no longer exists locally or on the remote`
  }
  const age = now - Date.parse(claim.claimedAt)
  if (!(age <= CLAIM_MAX_AGE_MS)) {
    return `claimed more than ${CLAIM_MAX_AGE_MS / (24 * 60 * 60 * 1000)} days ago`
  }
  return undefined
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** Runs `fn` while holding an exclusive lock file beside the claims file. */
function withLock(lockPath, fn) {
  mkdirSync(dirname(lockPath), { recursive: true })
  const deadline = Date.now() + LOCK_WAIT_MS
  let handle
  while (handle === undefined) {
    try {
      handle = openSync(lockPath, 'wx')
    } catch (error) {
      if (error.code !== 'EEXIST') {
        throw error
      }
      if (lockAge(lockPath) > LOCK_STALE_MS) {
        removeIfPresent(lockPath)
        continue
      }
      if (Date.now() > deadline) {
        throw new Error(
          `known_issue_claims_locked: ${lockPath} has been held for over ${LOCK_WAIT_MS} ms`,
        )
      }
      sleep(LOCK_RETRY_MS)
    }
  }
  try {
    writeFileSync(handle, `${process.pid}\n`)
    return fn()
  } finally {
    closeSync(handle)
    removeIfPresent(lockPath)
  }
}

function lockAge(lockPath) {
  try {
    return Date.now() - statSync(lockPath).mtimeMs
  } catch (error) {
    if (error.code === 'ENOENT') {
      return 0
    }
    throw error
  }
}

function removeIfPresent(path) {
  try {
    unlinkSync(path)
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error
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
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, `${JSON.stringify({ version: CLAIMS_VERSION, claims }, null, 2)}\n`)
  renameSync(temporary, path)
}

function git(args, options = {}) {
  const result = spawnSync('git', args, { encoding: 'utf8', ...options })
  return { ok: result.status === 0, out: (result.stdout ?? '').trim(), err: result.stderr ?? '' }
}

function requireGit(args, options) {
  const result = git(args, options)
  if (!result.ok) {
    throw new Error(`git ${args.join(' ')} failed: ${result.err}`)
  }
  return result.out
}

/** The checkout this command runs in: its root, shared git directory, branch and repository. */
function checkout(cwd) {
  const root = requireGit(['rev-parse', '--show-toplevel'], { cwd })
  const gitDir = resolve(root, requireGit(['rev-parse', '--git-common-dir'], { cwd: root }))
  const branch = git(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: root }).out
  const remote = git(['remote', 'get-url', 'origin'], { cwd: root })
  const repository = remote.ok ? normalizeRemote(remote.out) : gitDir
  return { root, gitDir, branch, repository }
}

function defaultBase(root) {
  const base = DEFAULT_BASES.find(
    (ref) => git(['rev-parse', '--verify', '--quiet', ref], { cwd: root }).ok,
  )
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

/** The entry numbers in the register at `ref`, read from git without a checkout. */
function numbersAt(root, ref) {
  const listed = requireGit(['ls-tree', '--name-only', `${ref}:${ENTRIES}`], { cwd: root })
  return listed
    .split('\n')
    .map((name) => /^KI-(\d{3,})\.md$/.exec(name))
    .filter(Boolean)
    .map((match) => Number(match[1]))
}

function branchExists(gitDir, branch) {
  return ['refs/heads/', 'refs/remotes/origin/'].some(
    (prefix) =>
      git(['--git-dir', gitDir, 'rev-parse', '--verify', '--quiet', `${prefix}${branch}`]).ok,
  )
}

/** Each claim for `repository` with the reason it is stale, if it is. */
function assess(claims, repository, baseNumbers, base, now) {
  const inBase = new Set(baseNumbers)
  return claims
    .filter((claim) => claim.repository === repository)
    .map((claim) => ({
      claim,
      stale: staleReason(
        claim,
        {
          base,
          inBase: inBase.has(idNumber(claim.id)),
          branchExists: branchExists(claim.gitDir, claim.branch),
        },
        now,
      ),
    }))
}

/** Claims with the stale ones for `repository` left out. */
function withoutStale(claims, assessed) {
  const stale = new Set(assessed.filter((item) => item.stale).map((item) => item.claim))
  return claims.filter((claim) => !stale.has(claim))
}

function claimCommand(here, options) {
  if (!here.branch) {
    throw new Error(
      'claim from a branch, not a detached HEAD: the claim is kept while its branch exists',
    )
  }
  if (!options.subject?.trim()) {
    throw new Error('--subject is required: one line saying what the entry is about')
  }
  const base = options.base ?? defaultBase(here.root)
  if (options.fetch) {
    fetchBase(here.root, base)
  }
  const baseNumbers = numbersAt(here.root, base)
  const local = parseRegister(readRegister(here.root)).entries
  const path = claimsFile()
  return withLock(`${path}.lock`, () => {
    const claims = readClaims(path)
    const live = withoutStale(
      claims,
      assess(claims, here.repository, baseNumbers, base, Date.now()),
    )
    const claimed = live
      .filter((claim) => claim.repository === here.repository)
      .map((claim) => idNumber(claim.id))
    const id = nextId([
      ...baseNumbers,
      ...[...local.values()].map((entry) => entry.number),
      ...claimed,
    ])
    const claim = {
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
    writeClaims(path, [...live, claim])
    return `${id}\n`
  })
}

function listCommand(here, options) {
  const base = options.base ?? defaultBase(here.root)
  const assessed = assess(
    readClaims(claimsFile()),
    here.repository,
    numbersAt(here.root, base),
    base,
    Date.now(),
  )
  if (!assessed.length) {
    return `No claims for ${here.repository}.\n`
  }
  const rows = assessed
    .sort((a, b) => idNumber(a.claim.id) - idNumber(b.claim.id))
    .map(({ claim, stale }) => {
      const state = stale ? `stale: ${stale}` : 'live'
      return `${claim.id}  ${claim.subject}\n        ${claim.branch} at ${claim.worktree}, ${claim.claimedAt}${claim.agent ? `, ${claim.agent}` : ''} (${state})`
    })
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
    if (claim.branch !== here.branch && !options.force) {
      throw new Error(
        `${id} is claimed by branch ${claim.branch}; pass --force to release it from here`,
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
  const baseNumbers = numbersAt(here.root, base)
  const path = claimsFile()
  return withLock(`${path}.lock`, () => {
    const claims = readClaims(path)
    const assessed = assess(claims, here.repository, baseNumbers, base, Date.now())
    const removed = assessed.filter((item) => item.stale)
    writeClaims(path, withoutStale(claims, assessed))
    return removed.length
      ? removed.map(({ claim, stale }) => `Pruned ${claim.id}: ${stale}`).join('\n') + '\n'
      : 'No stale claims.\n'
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

module.exports = { nextId, normalizeRemote, run, staleReason, withLock }
