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
// Neither `pr.base.sha`, which GitHub leaves behind, nor the live merge, which it rebuilds whenever
// main moves, is compared. The base is the merge's own parent, and `verify` requires it on main.
function checkTarget(pr, { base, head, parents }) {
  if (
    pr.state !== 'open' ||
    pr.base?.repo?.full_name !== repo ||
    pr.base.ref !== 'main' ||
    pr.head?.sha !== head ||
    parents !== base + ' ' + head
  ) {
    throw Error('Stale or unrelated merge')
  }
}
/** The CI run that asked is out of date. A newer commit's own run, or the push that merged it, is checked. */
class Superseded extends Error {}
function confirmTarget(number, target, ciHead, get = api) {
  const pr = get('pulls/' + number)
  if (ciHead && pr.head?.sha !== ciHead) {
    throw new Superseded('A newer commit replaced ' + ciHead)
  }
  if (ciHead && pr.state === 'closed') throw new Superseded('The pull request is closed.')
  if (ciHead !== undefined && ciHead !== target.head) throw Error('Stale CI head')
  checkTarget(pr, target)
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
// The verifier may change through review. Main's copy judges a pull request and the previous copy a
// push. A push runs its own workflow though, and its success is later taken as proof, so only these
// exact versions count, newest last. Add one only after checking that it runs the previous verifier.
const invocations = [
  '921aaf32ef1f8bd508cefc9401c88f2ab95694ad',
  '9356ca0b1bac546ff65e7dad0f6b73d3c44422cf',
]
function keepsVerifier(before, files) {
  for (const path of [entry, verifier]) {
    const file = files.get(path)
    if (file?.mode !== '100644' || file.type !== 'blob') {
      throw Error('Restore ' + path)
    }
  }
  // A merge built on an older main still holds that main's version, which it must not change.
  const { oid } = files.get(entry)
  const allowed = oid === invocations.at(-1) || oid === before.get(entry)?.oid
  if (!allowed || !invocations.includes(oid)) {
    throw Error('Unlisted version of ' + entry)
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
function verifiedPush(sha, get, accepted) {
  if (!accepted.includes(filesAt(sha).get(entry)?.oid)) return false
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
    // The first version could succeed without a verifier, so it proves the import only.
    // TODO(#1747): a push still being verified counts as unproven.
    if (verifiedPush(commit, get, invocations.slice(1))) return commit
  }
  if (!verifiedPush(first, get, invocations)) throw Error('Missing verified import push')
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
  // TODO(#1745): commits between `base` and a push's tip are not replayed.
  const candidate = filesAt(merge)
  preserved(anchor, candidate)
  keepsVerifier(filesAt(base), candidate)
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
  // Fetched with the merge, so a main that moved after the checkout is still ahead of its base.
  const main = revision(push ? 'HEAD' : 'refs/remotes/origin/main')
  const merge = revision('FETCH_HEAD')
  const base = push ? main : revision('FETCH_HEAD^1')
  if (
    push &&
    (merge !== process.env.GITHUB_SHA || git(['merge-base', base, merge]).trim() !== base)
  ) {
    throw Error('Invalid push comparison')
  }
  // A merge can be behind main. What landed since is checked again by the push that merges it.
  if (!push && git(['merge-base', main, base]).trim() !== base) {
    throw Error('Merge base is not on main')
  }
  const head = push ? merge : revision('FETCH_HEAD^2')
  const ciHead =
    process.env.GITHUB_EVENT_NAME === 'workflow_run' ? process.env.CI_HEAD || '' : undefined
  const confirm = () =>
    confirmTarget(
      number,
      { base, head, parents: git(['show', '-s', '--format=%P', merge]).trim() },
      ciHead,
    )
  if (!push) {
    confirm()
  }
  let result
  try {
    result = verifyHistory(base, merge)
  } catch (error) {
    // A commit replaced meanwhile is not a failure of the pull request.
    if (!push) {
      console.warn(error.message)
      confirm()
    }
    throw error
  }
  if (!push) {
    confirm()
    // The push compares a checkpoint with main as it is then, and a stale one has to be restored.
    // Only an advance names its own base. A repair puts back an older one.
    const files = filesAt(merge)
    const advances = files.has(checkpoint) && JSON.parse(blob(files, checkpoint)).revision === base
    if (advances && api('git/ref/heads/main').object.sha !== base) {
      throw Error('Refresh the checkpoint from main')
    }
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
  invocations,
  verifyHistory,
  verify,
}
