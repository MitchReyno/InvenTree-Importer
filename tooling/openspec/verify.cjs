'use strict'
const { execFileSync } = require('node:child_process')
const { api, repo, workflow } = require('./allocation.cjs')
const { isDeepStrictEqual } = require('node:util')
const { parse, owners } = require('./planning.cjs')
const { verifyRun } = require('./allocation.cjs')
const marker = 'openspec/register-retired.txt'
const register = 'docs/PLANNED_FUNCTIONALITY.md'
const entry = '.github/workflows/verify-bi.yml'
const policy = 'tooling/openspec/sequence.json'
function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
}
function revision(ref) {
  return git(['rev-parse', '--verify', ref]).trim()
}
// GitHub leaves `pr.base.sha` behind when it rebuilds the merge on a newer main, so the merge's own
// first parent is the base. `verify` checks that it is a commit of main.
function checkTarget(pr, base, head, merge, parents, liveMerge) {
  if (
    pr.state !== 'open' ||
    pr.base?.repo?.full_name !== repo ||
    pr.base.ref !== 'main' ||
    pr.head?.sha !== head ||
    liveMerge !== merge ||
    parents !== base + ' ' + head
  ) {
    throw Error('Stale or unrelated merge')
  }
}
/** The pull request has a newer commit than the CI run that asked. That commit's own run is checked. */
class Superseded extends Error {
  constructor(head) {
    super('A newer commit replaced ' + head)
  }
}
function confirmTarget(number, target, ciHead, get = api) {
  const { base, head, merge, parents } = target
  const pr = get('pulls/' + number)
  if (ciHead && pr.head?.sha !== ciHead) throw new Superseded(ciHead)
  if (ciHead !== undefined && ciHead !== head) throw Error('Stale CI head')
  const live = get('git/ref/pull/' + number + '/merge')
  checkTarget(
    pr,
    base,
    head,
    merge,
    parents,
    live.object?.type === 'commit' ? live.object.sha : undefined,
  )
}
function filesAt(ref) {
  const files = new Map()
  const entries = git([
    'ls-tree',
    '-rz',
    ref,
    '--',
    'openspec/changes',
    entry,
    workflow,
    'tooling/openspec',
    register,
    marker,
  ])
  for (const item of entries.split('\0').filter(Boolean)) {
    const tab = item.indexOf('\t')
    const [mode, type, oid] = item.slice(0, tab).split(' ')
    const path = item.slice(tab + 1)
    files.set(path, { mode, type, oid })
  }
  return files
}
function blob(files, name) {
  const file = files.get(name)
  if (file?.mode !== '100644' || file.type !== 'blob') {
    throw Error('Missing regular file ' + name)
  }
  return execFileSync('git', ['cat-file', 'blob', file.oid], {
    encoding: 'utf8',
    maxBuffer: 128 * 1024,
  })
}
function inventoryAt(files, read = blob) {
  const paths = new Set()
  for (const path of files.keys()) {
    if (
      path === marker ||
      path === register ||
      (path.startsWith('openspec/changes/') && path.endsWith('/planning.json'))
    ) {
      throw Error('Obsolete ' + path)
    }
    if (!path.startsWith('openspec/changes/')) {
      continue
    }
    const match = path.match(/^openspec\/changes\/((?:archive\/)?[^/]+)\//)
    if (!match || match[1] === 'archive') {
      throw Error('Unexpected change path ' + path)
    }
    paths.add(match[1])
  }
  return owners(
    [...paths].map((dir) => {
      const path = 'openspec/changes/' + dir
      const name = dir.replace(/^archive\/\d{4}-\d\d-\d\d-/, '')
      const data = parse(read(files, path + '/.openspec.yaml'))
      return {
        ...data,
        name,
        path,
        historical: dir.startsWith('archive/'),
        legacyIds: data.id ? [data.id] : [],
      }
    }),
  )
}
function compare(previous, rows, prove) {
  const current = new Map(rows.map((row) => [row.name, row]))
  for (const old of previous) {
    const next = current.get(old.name)
    if (!next) {
      if (old.historical || old.id || old.decision || old.priorChange || old.successor) {
        throw Error('Missing owner ' + old.name)
      }
      continue
    }
    for (const field of ['id', 'allocation', 'previousName', 'priorChange', 'successor']) {
      if (field === 'successor' && !old.historical) {
        continue
      }
      if (!isDeepStrictEqual(old[field], next[field])) {
        throw Error('Changed ' + field + ' on ' + old.name)
      }
    }
    if (old.historical && (!next.historical || next.path !== old.path)) {
      throw Error('Archive moved ' + old.name)
    }
    if (
      !old.historical &&
      next.historical &&
      !next.successor &&
      !['Done', 'Cancelled'].includes(next.decision) &&
      (old.id || old.decision || old.priorChange)
    ) {
      throw Error('Unfinished work needs a successor')
    }
  }
  const existing = new Set(previous.map((row) => row.name))
  for (const row of rows) {
    if (existing.has(row.name)) {
      continue
    }
    if (
      row.id &&
      (!row.allocation || row.previousName || row.historical || prove(row) !== row.id)
    ) {
      throw Error('Unverified new identity ' + row.name)
    }
  }
}
const verifier = 'tooling/openspec/verify.cjs'
// Must match the first import for good: what a number and its owner mean.
const protectedPaths = [
  workflow,
  policy,
  'tooling/openspec/allocation.cjs',
  'tooling/openspec/model.cjs',
  'tooling/openspec/planning.cjs',
]

// Bind the original import to the exact metadata blobs and complete artifact
// inventory checked by the pre-cutover verifier. Later prose edits stay free.
function checkImport(files, expected) {
  const records = []
  for (const [path, file] of files) {
    if (!path.startsWith('openspec/changes/')) {
      continue
    }
    const description = path.endsWith('/.openspec.yaml')
      ? [file.mode, file.type, file.oid].join(' ')
      : file.mode
    records.push(description + '\t' + path)
  }
  const fingerprint = execFileSync('git', ['hash-object', '--stdin'], {
    input: records.join('\0'),
    encoding: 'utf8',
  }).trim()
  if (fingerprint !== expected) {
    throw Error('Unverified import inventory')
  }
}
function preserved(anchor, files) {
  for (const path of protectedPaths) {
    if (!anchor.has(path) || !isDeepStrictEqual(anchor.get(path), files.get(path))) {
      throw Error('Restore protected file ' + path)
    }
  }
}
// The verifier and its workflow may change through review. A pull request is still judged by main's
// copy and a push by the copy before it, so neither can weaken its own check, only remove it.
function keepsVerifier(files) {
  for (const path of [entry, verifier]) {
    const file = files.get(path)
    if (file?.mode !== '100644' || file.type !== 'blob') {
      throw Error('Restore ' + path)
    }
  }
}
class MissingEvidence extends Error {}
function allocationProof(config, get) {
  const verified = new Map()
  function evidence(path) {
    try {
      return get(path)
    } catch (error) {
      throw new MissingEvidence('Missing evidence for ' + path, { cause: error })
    }
  }
  return (row) => {
    const proof = row.allocation
    const key = JSON.stringify([row.id, row.name, proof.request, proof.runId])
    if (!verified.has(key)) {
      const run = evidence('actions/runs/' + proof.runId)
      const slug = row.name.slice(row.id.length + 1)
      const id = verifyRun(run, slug, proof, config, evidence)
      if (id === row.id) verified.set(key, id)
      return id
    }
    return verified.get(key)
  }
}
const checkpoint = 'tooling/openspec/checkpoint.json'
function checkAdvance(base, revisionToCheck, files) {
  const changes = git(['diff', '--no-renames', '--name-only', '-z', base, revisionToCheck, '--'])
  if (changes !== checkpoint + '\0' || !files.has(checkpoint))
    throw Error('Expected standalone checkpoint advancement')
  const expected = { revision: base, inventory: revision(base + ':openspec/changes') }
  if (!isDeepStrictEqual(JSON.parse(blob(files, checkpoint)), expected))
    throw Error('Stale checkpoint or incorrect inventory')
}
// A successful PR check alone does not identify what actually landed. Pin the
// installed workflow and require its verification step on the integrated SHA.
function verifiedPush(sha, get) {
  const { workflow_runs: runs } = get(
    'actions/workflows/verify-bi.yml/runs?event=push&head_sha=' + sha,
  )
  return runs.some((run) => {
    if (
      !Number.isSafeInteger(run.id) ||
      run.workflow_id !== 462010652 ||
      run.path !== entry ||
      run.repository?.full_name !== repo ||
      run.head_repository?.full_name !== repo ||
      run.event !== 'push' ||
      run.head_branch !== 'main' ||
      run.head_sha !== sha ||
      run.status !== 'completed' ||
      run.conclusion !== 'success'
    )
      return false
    const { jobs } = get('actions/runs/' + run.id + '/jobs')
    return jobs.some(
      (job) =>
        job.name === 'verify' &&
        job.run_id === run.id &&
        job.head_sha === sha &&
        job.conclusion === 'success' &&
        job.steps?.some(
          (step) =>
            step.name === 'Check merge objects with trusted main' && step.conclusion === 'success',
        ),
    )
  })
}
// Only a standalone checkpoint already merged via a reviewed main PR is a
// trust boundary. A direct push or the proposed tree cannot start the replay.
function replayStart(first, base, anchor, get) {
  if (anchor.has(checkpoint)) throw Error('Unexpected import checkpoint')
  const advances = git([
    'log',
    '--first-parent',
    '--format=%H',
    first + '..' + base,
    '--',
    checkpoint,
  ])
  for (const commit of advances.trim().split('\n').filter(Boolean)) {
    const files = filesAt(commit)
    // An invalid push cannot move the boundary or prevent exact restoration.
    try {
      checkAdvance(revision(commit + '^1'), commit, files)
      preserved(anchor, files)
    } catch (error) {
      console.warn('Ignoring invalid checkpoint at ' + commit + ': ' + error.message)
      continue
    }
    const prs = get('commits/' + commit + '/pulls')
    if (
      !prs.some((pr) => pr.merged_at && pr.base?.ref === 'main' && pr.base.repo?.full_name === repo)
    )
      continue
    if (verifiedPush(commit, get)) return commit
  }
  if (!verifiedPush(first, get)) throw Error('Missing verified import push')
  return first
}
function verifyHistory(base, merge, get = api) {
  // Walk first-parent metadata changes, retaining the last intact owner set
  // through a damaged tip. A lost name must be restored before it can move.
  const history = git(['log', '--first-parent', '--reverse', '--format=%H', base, '--', policy])
    .trim()
    .split('\n')
  const first = history[0]
  if (!first) {
    throw Error('Missing verified transition')
  }
  const anchor = filesAt(first)
  const config = JSON.parse(blob(anchor, policy))
  checkImport(anchor, config.importInventory)
  // The push uses the workflow in the integrated tree. Its invocation must
  // still load the trusted verifier from before the cutover.
  const parent = filesAt(revision(first + '^1'))
  if (
    parent.get(entry)?.mode !== '100644' ||
    !isDeepStrictEqual(parent.get(entry), anchor.get(entry))
  ) {
    throw Error('Changed import invocation')
  }
  const prove = allocationProof(config, get)
  const cache = new Map()
  function metadata(files, path) {
    const oid = files.get(path)?.oid
    if (!oid || files.get(path).mode !== '100644') {
      throw Error('Missing metadata ' + path)
    }
    if (!cache.has(oid)) {
      cache.set(oid, blob(files, path))
    }
    return cache.get(oid)
  }
  const rows = (files) => inventoryAt(files, metadata)
  const start = replayStart(first, base, anchor, get)
  const trusted = start === first ? anchor : filesAt(start)
  const lastCheckpoint = trusted.get(checkpoint)
  const restoring = !isDeepStrictEqual(filesAt(base).get(checkpoint), lastCheckpoint)
  if (restoring && !isDeepStrictEqual(filesAt(merge).get(checkpoint), lastCheckpoint)) {
    throw Error('Restore last verified checkpoint')
  }
  let previous = rows(trusted)
  const known = new Map(previous.filter((r) => r.id).map((r) => [r.id, r.name]))
  const commits = git([
    'log',
    '--first-parent',
    '--reverse',
    '--format=%H',
    start + '..' + base,
    '--',
    'openspec/changes',
    ...protectedPaths,
    register,
    marker,
  ])
    .trim()
    .split('\n')
    .filter(Boolean)
  for (const commit of commits) {
    const files = filesAt(commit)
    try {
      preserved(anchor, files)
      const current = rows(files)
      compare(previous, current, prove)
      for (const row of current) {
        if (row.id) {
          known.set(row.id, row.name)
        }
      }
      previous = current
    } catch (error) {
      if (error instanceof MissingEvidence) throw error
      console.warn('Checking repair after ' + commit + ': ' + error.message)
    }
  }
  const candidate = filesAt(merge)
  preserved(anchor, candidate)
  keepsVerifier(candidate)
  const current = rows(candidate)
  for (const [id, name] of known) {
    if (!current.some((r) => r.id === id && r.name === name)) {
      throw Error('Restore ' + id + ' to ' + name)
    }
  }
  compare(previous, current, prove)
  if (!isDeepStrictEqual(lastCheckpoint, candidate.get(checkpoint))) {
    checkAdvance(base, merge, candidate)
  }
  return 'Verified ownership'
}
function verify(number) {
  const push = process.env.GITHUB_EVENT_NAME === 'push'
  if (
    (!push && !/^[1-9]\d*$/.test(number)) ||
    git(['rev-parse', '--is-shallow-repository']).trim() !== 'false'
  ) {
    throw Error('Need PR number and full history')
  }
  const trusted = revision('HEAD')
  const merge = revision('FETCH_HEAD')
  const base = push ? trusted : revision('FETCH_HEAD^1')
  if (
    push &&
    (merge !== process.env.GITHUB_SHA || git(['merge-base', base, merge]).trim() !== base)
  ) {
    throw Error('Invalid push comparison')
  }
  // A merge can be behind main. What landed since is checked again by the push that merges it.
  if (!push && git(['merge-base', trusted, base]).trim() !== base) {
    throw Error('Merge base is not on main')
  }
  const head = push ? merge : revision('FETCH_HEAD^2')
  const ciHead =
    process.env.GITHUB_EVENT_NAME === 'workflow_run' ? process.env.CI_HEAD || '' : undefined
  const confirm = () =>
    confirmTarget(
      number,
      { base, head, merge, parents: git(['show', '-s', '--format=%P', merge]).trim() },
      ciHead,
    )
  if (!push) {
    confirm()
  }
  const result = verifyHistory(base, merge)
  if (!push) {
    confirm()
  }
  console.log(
    JSON.stringify({ number, base, head, merge, tree: revision('FETCH_HEAD^{tree}'), result }),
  )
}
if (require.main === module) {
  try {
    verify(process.env.PR_NUMBER)
  } catch (error) {
    if (!(error instanceof Superseded)) {
      throw error
    }
    console.log('::notice::Nothing verified. ' + error.message)
  }
}
module.exports = {
  Superseded,
  checkTarget,
  confirmTarget,
  compare,
  inventoryAt,
  entry,
  verifyHistory,
  verify,
}
