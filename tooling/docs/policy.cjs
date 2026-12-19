'use strict'
const { posix } = require('node:path')
const { resolveLink } = require('./markdown.cjs')
const classes = [
  'instructions',
  'writing',
  'map',
  'architecture',
  'subsystem',
  'readme',
  'module',
  'guidelines',
  'testing',
  'reference',
]
const markdown = /\.(?:md|markdown|mdown|mkdn|mkd|mkdown)$/i
const code = /\.(?:[cm]?[jt]sx?|py|sh|rs|go|java|sql)$/i
const chronology =
  /\b(previously|originally|was introduced|as of|review round|implementation phase|self-assessment|verification results)\b|\b(?:PR|pull request)\s*#\d+|\b(?:completed task|task \d+(?:\.\d+)? completed)\b/i

function classify(path, policy) {
  if (
    path === 'THIRD-PARTY-NOTICES.md' ||
    path === 'docs/PLANNED_FUNCTIONALITY.md' ||
    /^(?:openspec\/changes\/archive|docs\/bench-intake\/reference)\/|(?:^|\/)(?:generated|vendor)\//.test(
      path,
    )
  ) {
    return 'preserved'
  }
  if (path.startsWith('openspec/schemas/bench-intake/guides/')) {
    return 'reference'
  }
  if (/^(?:openspec|\.agents|\.claude|\.codex|\.github)\//.test(path)) {
    return 'workflow'
  }
  if (path === 'AGENTS.md') {
    return 'instructions'
  }
  if (path === 'DOCUMENTATION.md') {
    return 'writing'
  }
  if (path === 'ARCHITECTURE.md') {
    return 'map'
  }
  const name = posix.basename(path)
  if (name === 'README.md') {
    return /\/(?:src|tests?|__tests__)\//.test(path) ? 'module' : 'readme'
  }
  if (name === 'ARCHITECTURE.md') {
    return path.split('/').length === 2 ? 'architecture' : 'subsystem'
  }
  if (name === 'CODE_GUIDELINES.md') {
    return 'guidelines'
  }
  if (name === 'TESTING.md') {
    return 'testing'
  }
  if (path.startsWith('docs/') || policy.areas.includes(path.split('/')[0])) {
    return 'reference'
  }
  return 'unclassified'
}

function validate(policy, docs) {
  if (
    !policy ||
    typeof policy.entry !== 'string' ||
    !Array.isArray(policy.areas) ||
    !policy.areas.length ||
    policy.areas.some((area) => typeof area !== 'string' || !/^[a-z][a-z0-9-]*$/.test(area)) ||
    !['regressions', 'strict'].includes(policy.rollout) ||
    classes.some((k) => !Number.isSafeInteger(policy.budgets?.[k]) || policy.budgets[k] < 1) ||
    !policy.exceptions ||
    typeof policy.exceptions !== 'object' ||
    Array.isArray(policy.exceptions)
  ) {
    throw new Error(
      'Invalid documentation policy. Check entry, areas, budgets, rollout and exceptions.',
    )
  }
  for (const [path, ex] of Object.entries(policy.exceptions)) {
    const type = classify(path, policy)
    if (
      !markdown.test(path) ||
      !docs.has(path) ||
      /[*?\[\]]/.test(path) ||
      !classes.includes(type) ||
      type === 'module' ||
      !Number.isSafeInteger(ex?.max) ||
      ex.max <= policy.budgets[type] ||
      ![ex.reason, ex.review].every((v) => typeof v === 'string' && v.trim())
    ) {
      throw new Error(
        'Invalid size exception for ' +
          path +
          '. Supply an existing guide, maximum, reason and review trigger.',
      )
    }
  }
}

function directories(files) {
  const dirs = new Set(['.'])
  for (const path of files) {
    let dir = posix.dirname(path)
    while (!dirs.has(dir)) {
      dirs.add(dir)
      dir = posix.dirname(dir)
    }
  }
  return dirs
}

function targets(docs, files, policy, issue) {
  const dirs = directories(files)
  const graph = new Map()
  const triggers = new Set([
    'always',
    'documentation',
    'tests',
    'code',
    ...policy.areas,
    ...policy.areas.map((a) => a + ' tests'),
  ])
  for (const [path, doc] of docs) {
    if (classify(path, policy) === 'preserved') {
      continue
    }
    const links = new Set()
    graph.set(path, links)
    for (const { url, line } of doc.links) {
      let link
      try {
        link = resolveLink(path, url)
      } catch {
        issue('link', path, line, 'Repair invalid local link ' + url)
        continue
      }
      if (!link) {
        continue
      }
      const dest = dirs.has(link.path) ? posix.join(link.path, 'README.md') : link.path
      links.add(dest)
      if (!files.has(dest) && !dirs.has(link.path)) {
        issue('link', path, line, 'Restore target or update ' + url)
      } else if (link.anchor && markdown.test(dest) && !docs.get(dest)?.anchors.has(link.anchor)) {
        issue('anchor', path, line, 'Restore heading or update ' + url)
      }
    }
    if (!classes.includes(classify(path, policy))) {
      continue
    }
    if (
      path === policy.entry &&
      (!doc.hasReading || !doc.required.some((edge) => edge.trigger === 'always'))
    ) {
      issue('reading', path, 1, 'Declare Required reading with an Always list item')
    }
    for (const { trigger, urls, line } of doc.required) {
      if (!triggers.has(trigger) || !urls.length) {
        issue('reading', path, line, 'Check reading trigger and links: ' + trigger)
      }
      for (const url of urls) {
        let target
        try {
          target = resolveLink(path, url)?.path
        } catch {
          continue
        }
        if (!docs.has(target)) {
          issue('reading', path, line, 'Name a local reading document: ' + url)
        }
      }
    }
  }
  return graph
}

function readingRoutes(docs, files, policy, issue, legacy) {
  if (!docs.has(policy.entry)) {
    issue('entry', policy.entry, 1, 'Restore the required reading entry')
  }
  const routes = []
  const places = new Set(policy.areas)
  for (const file of files) {
    if (code.test(file) && policy.areas.includes(file.split('/')[0])) {
      places.add(posix.dirname(file))
    }
  }
  function route(path, kind) {
    const area = path.split('/')[0]
    const triggers = new Set(['always', kind])
    if (kind !== 'documentation') {
      triggers.add('code')
    }
    if (kind === 'tests') {
      triggers.add(area + ' tests')
    }
    if (path !== '.') {
      triggers.add(area)
    }
    const seen = new Set()
    function add(file) {
      if (seen.has(file) || !docs.has(file)) {
        return
      }
      seen.add(file)
      for (const { trigger, urls } of docs.get(file).required) {
        if (!triggers.has(trigger)) {
          continue
        }
        for (const url of urls) {
          let next
          try {
            next = resolveLink(file, url)
          } catch {
            continue
          }
          if (next) {
            add(next.path)
          }
        }
      }
    }
    add(policy.entry)
    if (path !== '.' && kind !== 'documentation') {
      let dir = ''
      for (const part of legacy ? [area] : path.split('/')) {
        dir = posix.join(dir, part)
        add(posix.join(dir, 'README.md'))
      }
      if (kind === 'tests') {
        add(area + '/TESTING.md')
      }
    }
    const words = [...seen].reduce((total, file) => total + docs.get(file).words, 0)
    routes.push({ key: path + ' ' + kind, path, kind, files: [...seen], words })
  }
  route('.', 'documentation')
  for (const area of policy.areas) {
    route(area, 'documentation')
  }
  for (const path of places) {
    route(path, 'code')
    route(path, 'tests')
  }
  return routes
}

function reachable(graph, roots) {
  const seen = new Set(roots)
  for (const file of seen) {
    for (const next of graph.get(file) || []) {
      seen.add(next)
    }
  }
  return seen
}

function inspect(docs, files, policy, { legacy = false } = {}) {
  validate(policy, docs)
  const issues = []
  const guides = []
  const issue = (rule, path, line, message, level = 'error') =>
    issues.push({ rule, path, line, message, level })
  const graph = targets(docs, files, policy, issue)
  const routes = readingRoutes(docs, files, policy, issue, legacy)
  const reached = reachable(graph, ['README.md', ...routes.flatMap((r) => r.files)])
  const copies = new Map()
  const sourceDirs = directories([...files].filter((path) => code.test(path)))
  for (const [path, doc] of docs) {
    const type = classify(path, policy)
    const warn = (rule, line, message) => issue(rule, path, line, message, 'warning')
    if (type === 'unclassified') {
      warn('unclassified', 1, 'Classify this document in the documentation policy')
    }
    if (!classes.includes(type) && type !== 'unclassified') {
      continue
    }
    const limit = policy.exceptions[path]?.max ?? policy.budgets[type] ?? policy.budgets.reference
    guides.push({ path, type, words: doc.words, examples: doc.examples, limit })
    if (!doc.scoped) {
      issue('scope', path, 1, 'Add Purpose, Include and Exclude paragraphs after the title')
    }
    if (doc.emptyBody) {
      warn('boilerplate', 1, 'Replace placeholders with useful content or remove the guide')
    }
    if (!reached.has(path)) {
      warn('orphan', 1, 'Link to this guide from an entry point')
    }
    if (type === 'module') {
      if (!sourceDirs.has(posix.dirname(path))) {
        warn('stranded', 1, 'Check whether this README should move with the source')
      }
      if (doc.words > limit) {
        warn('module-size', 1, 'Review local guidance above ' + limit + ' words')
      }
    }
    for (const section of doc.sections) {
      if (section.depth > 1 && section.words >= 1000) {
        warn('section', section.line, 'Review long section ' + section.heading)
      }
    }
    for (const part of doc.prose) {
      if (part.words >= 150) {
        warn('paragraph', part.line, 'Consider shortening this paragraph')
      }
      if (!path.startsWith('openspec/') && chronology.test(part.text)) {
        warn('history', part.line, 'Keep history only if it changes an action today')
      }
      if (part.words < 80) {
        continue
      }
      const key = part.text.toLowerCase()
      if (!copies.has(key)) {
        copies.set(key, path)
      }
      if (copies.get(key) !== path) {
        warn('duplicate', part.line, 'Consider linking to ' + copies.get(key))
      }
    }
    for (const link of doc.links) {
      if (
        !path.startsWith('openspec/') &&
        !link.quoted &&
        /(?:openspec\/changes\/archive\/|github\.com\/[^/]+\/[^/]+\/pull\/\d+)/.test(link.url)
      ) {
        warn('history', link.line, 'Check the historical reference still guides an action')
      }
    }
  }
  return { issues, guides, routes }
}

module.exports = { inspect, classify, markdown, validate }
