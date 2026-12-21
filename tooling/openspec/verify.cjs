'use strict'
const { execFileSync } = require('node:child_process')
const { api, repo, workflow } = require('./allocation.cjs')
const { plan } = require('./migration.cjs')
const { marker, register } = require('./retirement.cjs')
const entry = '.github/workflows/verify-bi.yml'
const policy = 'tooling/openspec/sequence.json'
function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
}
function revision(ref) {
  return git(['rev-parse', '--verify', ref]).trim()
}
function checkTarget(pr, base, head, merge, parents, liveMerge) {
  if (
    pr.state !== 'open' ||
    pr.base?.repo?.full_name !== repo ||
    pr.base.ref !== 'main' ||
    pr.base.sha !== base ||
    pr.head?.sha !== head ||
    liveMerge !== merge ||
    parents !== base + ' ' + head
  ) {
    throw Error('Stale or unrelated merge')
  }
}
function confirmTarget(number, target, ciHead, get = api) {
  const { base, head, merge, parents } = target
  if (ciHead !== undefined && ciHead !== head) throw Error('Stale CI head')
  const pr = get('pulls/' + number)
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
function protect(base, candidate) {
  // The reviewed transition replaces the one-time verifier with the history
  // verifier, keeping the same workflow and command. Only the parent executes.
  const script = 'tooling/openspec/verify.cjs'
  if (candidate.get(script)?.mode !== '100644') {
    throw Error('Missing verifier')
  }
  const protectedPaths = [entry, workflow]
  if (!candidate.has(policy)) {
    protectedPaths.push(script)
  } else if (candidate.get(script).oid === base.get(script).oid) {
    throw Error('Missing ongoing verifier')
  }
  for (const name of protectedPaths) {
    const original = base.get(name)
    if (
      !original ||
      original.mode !== '100644' ||
      candidate.get(name)?.mode !== original.mode ||
      candidate.get(name)?.oid !== original.oid
    ) {
      throw Error('Protected invocation changed: ' + name)
    }
  }
}
function transition(base, candidate, read, expected) {
  protect(base, candidate)
  if (base.has(policy)) {
    throw Error('Cutover requires ongoing ownership checks')
  }
  if (!candidate.has(policy)) {
    if (!candidate.has(register) || !candidate.has(marker)) {
      throw Error('Missing cutover policy')
    }
    return 'Dormant'
  }
  const config = JSON.parse(read(candidate, policy))
  const moves = expected(config.date)
  const offset = Math.max(...moves.map((m) => Number(m.fields.id?.slice(3) ?? 0)))
  if (
    config.offset !== offset ||
    config.definition !== base.get(workflow).oid ||
    !Number.isSafeInteger(config.workflowId) ||
    config.workflowId < 1
  ) {
    throw Error('Invalid sequence')
  }
  // References may change inside artifacts. Require every source file and
  // its Git mode even when the contents must be reviewed separately.
  for (const move of moves) {
    if (move.from === register) {
      continue
    }
    for (const [path, file] of base) {
      if (!path.startsWith(move.from + '/')) {
        continue
      }
      const suffix = path.slice(move.from.length)
      if (suffix === '/planning.json' || suffix === '/.openspec.yaml') {
        continue
      }
      const target = candidate.get(move.to + suffix)
      if (!target || target.mode !== file.mode || target.type !== file.type) {
        throw Error('Missing or changed artifact type ' + path)
      }
    }
  }
  const pending = new Set()
  for (const name of candidate.keys()) {
    if (name === register || name === marker || name.endsWith('/planning.json')) {
      throw Error('Obsolete planning data')
    }
    const owner = name.match(/^openspec\/changes\/((?:archive\/)?[^/]+)\//)
    if (owner) {
      pending.add('openspec/changes/' + owner[1])
    }
  }
  for (const move of moves) {
    if (!pending.delete(move.to) || read(candidate, move.to + '/.openspec.yaml') !== move.yaml) {
      throw Error('Unreconciled import ' + move.to)
    }
  }
  if (pending.size) {
    throw Error('Unexpected owners: ' + [...pending].join(', '))
  }
  return 'Verified transition'
}
function verify(number) {
  const push = process.env.GITHUB_EVENT_NAME === 'push'
  if (
    (!push && !/^[1-9]\d*$/.test(number)) ||
    git(['rev-parse', '--is-shallow-repository']).trim() !== 'false'
  ) {
    throw Error('Need PR number and full history')
  }
  const base = revision('HEAD')
  const merge = revision('FETCH_HEAD')
  if (
    push &&
    (merge !== process.env.GITHUB_SHA || git(['merge-base', base, merge]).trim() !== base)
  ) {
    throw Error('Invalid push comparison')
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
  const parent = filesAt(base)
  const candidate = filesAt(merge)
  const result = transition(parent, candidate, blob, (date) => plan(process.cwd(), date))
  if (candidate.has(policy)) {
    const config = JSON.parse(blob(candidate, policy))
    const remote = api('actions/workflows/allocate-bi.yml')
    if (remote.id !== config.workflowId || remote.path !== workflow || remote.state !== 'active') {
      throw Error('Wrong allocation workflow')
    }
  }
  if (!push) {
    confirm()
  }
  console.log(
    JSON.stringify({ number, base, head, merge, tree: revision('FETCH_HEAD^{tree}'), result }),
  )
}
if (require.main === module) {
  verify(process.env.PR_NUMBER)
}
module.exports = { checkTarget, confirmTarget, transition, entry, policy }
