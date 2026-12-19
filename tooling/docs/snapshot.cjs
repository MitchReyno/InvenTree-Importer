'use strict'
const { readFileSync, lstatSync } = require('node:fs')
const { join, posix } = require('node:path')
const { runGit, trackedFiles, readBlobs } = require('../impact-analysis/git.cjs')
const { parse, resolveLink } = require('./markdown.cjs')
const { classify, markdown } = require('./policy.cjs')
const policyPath = 'tooling/docs/policy.json'

function revision(root, ref) {
  const result = runGit(
    root,
    ['rev-parse', '--verify', '--quiet', '--end-of-options', ref + '^{commit}'],
    { allowStatus: [0, 1] },
  )
  if (result.status !== 0) {
    throw new Error('Cannot read revision ' + ref + '. Fetch the comparison history.')
  }
  return result.stdout.trim()
}

function workFile(root, path) {
  if (
    posix.normalize(path) !== path ||
    posix.isAbsolute(path) ||
    path.split('/').some((x) => !x || x === '..' || x === '.git')
  ) {
    throw new Error('Invalid repository path: ' + path)
  }
  let current = root
  for (const part of path.split('/')) {
    current = join(current, part)
    const stat = lstatSync(current, { throwIfNoEntry: false })
    if (!stat) {
      return false
    }
    if (stat.isSymbolicLink()) {
      return null
    }
  }
  return lstatSync(current).isFile()
}

function snapshot(root, source, additions = []) {
  const files = new Set()
  const ids = new Map()
  const texts = new Map()
  const blocked = []
  const work = source === 'work'
  const entries = trackedFiles(
    root,
    work || source === 'index' ? { kind: 'index' } : { kind: 'commit', head: source },
  )
  if ((work || source === 'index') && runGit(root, ['ls-files', '-u', '-z']).stdout) {
    throw new Error('Resolve conflicts before checking documentation')
  }
  if (work) {
    for (const path of additions) {
      if (!markdown.test(path) || !workFile(root, path)) {
        throw new Error('Select an existing local Markdown file: ' + path)
      }
      entries.push({ path, mode: '100644' })
    }
  }
  for (const { path, mode, blob } of entries) {
    const read = path === policyPath || markdown.test(path)
    if (!mode.startsWith('100')) {
      if (read) {
        blocked.push(path)
      }
      continue
    }
    const local = work ? workFile(root, path) : true
    if (!local) {
      if (read && local === null) {
        blocked.push(path)
      }
      continue
    }
    files.add(path)
    if (!read) {
      continue
    }
    if (work) {
      texts.set(path, readFileSync(join(root, path), 'utf8'))
    } else {
      ids.set(path, blob)
    }
  }
  const data = readBlobs(root, [...ids.values()])
  for (const [path, id] of ids) {
    if (!data.has(id)) {
      throw new Error('Missing documentation blob for ' + path)
    }
    texts.set(path, data.get(id).toString('utf8'))
  }
  return { files, texts, blocked }
}

function collect(tree, policy, cache) {
  const docs = new Map()
  const queue = new Set()
  for (const path of tree.texts.keys()) {
    if (markdown.test(path) && classify(path, policy) !== 'preserved') {
      queue.add(path)
    }
  }
  for (const path of queue) {
    const text = tree.texts.get(path)
    if (!cache.has(text)) {
      cache.set(text, parse(text))
    }
    const doc = cache.get(text)
    docs.set(path, doc)
    if (classify(path, policy) === 'preserved') {
      continue
    }
    for (const { url } of doc.links) {
      if (!url.includes('#')) {
        continue
      }
      let dest
      try {
        dest = resolveLink(path, url)
      } catch {
        continue
      }
      if (!dest) {
        continue
      }
      const target = tree.texts.has(dest.path) ? dest.path : posix.join(dest.path, 'README.md')
      if (markdown.test(target) && tree.texts.has(target)) {
        queue.add(target)
      }
    }
  }
  return docs
}

function readPolicy(tree) {
  try {
    const policy = JSON.parse(tree.texts.get(policyPath))
    if (!Array.isArray(policy.areas)) {
      throw new Error('Missing areas')
    }
    return policy
  } catch {
    throw new Error('Cannot read documentation policy at ' + policyPath)
  }
}

function trees(root, { base = 'HEAD', head, staged, additions = [], ci }) {
  let target = staged ? 'index' : 'work'
  if (head) {
    target = revision(root, head)
  }
  if (ci) {
    target = revision(root, 'HEAD')
    if (process.env.GITHUB_EVENT_NAME === 'pull_request') {
      if (
        !runGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD^2'], { allowStatus: [0, 1] })
          .stdout
      ) {
        throw new Error('Expected the tested merge commit. Fetch full history.')
      }
      base = 'HEAD^1'
    } else if (process.env.GITHUB_EVENT_NAME === 'push') {
      base = process.env.DOCS_BEFORE
      if (!/^[0-9a-f]{40}$/.test(base || '')) {
        throw new Error('Missing push history. Supply DOCS_BEFORE.')
      }
    } else {
      throw new Error('Unsupported CI event')
    }
  }
  const after = snapshot(root, target, additions)
  if (ci && /^0+$/.test(base)) {
    const parent = runGit(root, ['cat-file', '-p', target]).stdout.split('\n\n')[0]
    if (/^parent /m.test(parent)) {
      throw new Error('Missing pre-push history for non-initial commit')
    }
    return { before: { files: new Set(), texts: new Map(), blocked: [] }, after }
  }
  const before = snapshot(root, revision(root, base))
  return { before, after }
}

module.exports = { policyPath, readPolicy, collect, trees }
