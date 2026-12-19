'use strict'
const { collect, readPolicy, policyPath } = require('./snapshot.cjs')
const { inspect, classify, validate } = require('./policy.cjs')

function bySize(a, b) {
  return b.words - a.words || a.path.localeCompare(b.path)
}

function deltas(current, previous, field) {
  const old = new Map(previous.map((row) => [row[field], row]))
  return current
    .map((row) => {
      const prior = old.get(row[field])
      const before = prior?.words ?? 0
      return { ...row, before, delta: row.words - before }
    })
    .sort(bySize)
}

function analyse({ before, after }) {
  const policy = readPolicy(after)
  const established = before.texts.has(policyPath)
  // A repair must still compare against actual base content. Never inherit a
  // waiver from the candidate when reconstructing an unreadable base policy.
  let original = { ...policy, exceptions: {} }
  let recovery
  if (established) {
    try {
      const previous = readPolicy(before)
      validate(previous, before.texts)
      original = previous
    } catch (error) {
      recovery =
        'Invalid base policy. Comparing base files under the repaired rules without exceptions. ' +
        error.message
    }
  }
  const cache = new Map()
  const oldDocs = collect(before, original, cache)
  const nextDocs = collect(after, policy, cache)
  // Before labelled reading lists, the root instructions named these obligations in prose.
  if (!established && oldDocs.has('AGENTS.md') && !oldDocs.get('AGENTS.md').hasReading) {
    const required = [
      { trigger: 'always', urls: ['CODE_GUIDELINES.md', 'ARCHITECTURE.md', 'TESTING.md'] },
    ]
    for (const area of ['backend', 'frontend', 'intake-server']) {
      required.push({
        trigger: area,
        urls: [area + '/CODE_GUIDELINES.md', area + '/ARCHITECTURE.md', area + '/README.md'],
      })
    }
    const frontend = oldDocs.get('frontend/README.md')
    if (frontend && !frontend.hasReading) {
      oldDocs.set('frontend/README.md', {
        ...frontend,
        hasReading: true,
        required: [{ trigger: 'always', urls: ['../README.md'] }],
      })
    }
    oldDocs.set('AGENTS.md', { ...oldDocs.get('AGENTS.md'), required, hasReading: true })
  }
  const prior = inspect(oldDocs, before.files, original, { legacy: !established })
  const current = inspect(nextDocs, after.files, policy)
  const guides = deltas(current.guides, prior.guides, 'path')
  const routes = deltas(current.routes, prior.routes, 'key')
  const findings = []
  const push = (level, rule, path, message) =>
    findings.push({ level, rule, path, line: 1, message })
  if (recovery) {
    push('warning', 'recovery', policyPath, recovery)
  }
  const existing = new Map()
  function identity(i) {
    return JSON.stringify([i.path, i.rule, i.message])
  }
  for (const i of prior.issues) {
    existing.set(identity(i), (existing.get(identity(i)) || 0) + 1)
  }
  for (const i of current.issues) {
    const id = identity(i)
    const count = existing.get(id) || 0
    if (count) {
      existing.set(id, count - 1)
    }
    const deferred =
      count > 0 && policy.rollout === 'regressions' && ['scope', 'link', 'anchor'].includes(i.rule)
    findings.push({ ...i, existing: count > 0, deferred })
  }
  for (const path of after.blocked) {
    push('error', 'unsafe', path, 'Supply a regular file instead of a symlink')
  }
  for (const guide of guides) {
    if (guide.type === 'module' || guide.words <= guide.limit) {
      continue
    }
    const level = guide.words > guide.before ? 'error' : 'warning'
    push(
      level,
      'budget',
      guide.path,
      `Reduce or justify size: ${guide.before} -> ${guide.words} words (budget ${guide.limit})`,
    )
  }
  const changedRoutes = routes.filter((r) => r.delta > 0)
  for (const row of changedRoutes) {
    push(
      'warning',
      'growth',
      row.path,
      `${row.kind} reading grew from ${row.before} to ${row.words} words. Check required guides.`,
    )
  }
  const policyChanged = before.texts.get(policyPath) !== after.texts.get(policyPath)
  if (policyChanged) {
    push('warning', 'policy', policyPath, 'Review budgets, reading areas, rollout and exceptions')
  }
  for (const path of new Set([...before.texts.keys(), ...after.texts.keys()])) {
    if (before.texts.get(path) === after.texts.get(path)) {
      continue
    }
    if (classify(path, policy) === 'preserved') {
      push('warning', 'preserved', path, 'Verify intentional changes to protected content')
    }
  }
  const readings = (tree) =>
    [...tree]
      .filter(([, d]) => d.hasReading)
      .map(([path, d]) => [path, d.required.map(({ trigger, urls }) => [trigger, urls])])
      .sort()
  const edges = readings(nextDocs)
  if (JSON.stringify(edges) !== JSON.stringify(readings(oldDocs))) {
    push('warning', 'reading-change', policy.entry, 'Review changed reading obligations')
  }
  const failures = findings.filter((i) => i.level === 'error' && !i.deferred)
  return {
    policyChanged,
    budgets: policy.budgets,
    exceptions: policy.exceptions,
    edges,
    guides,
    routes,
    findings,
    failures,
  }
}

function render(report, full = false) {
  const lines = []
  const areas = new Set()
  for (const route of report.routes) {
    const key = route.path.split('/')[0] + ' ' + route.kind
    if (full) {
      lines.push(
        route.key +
          ': ' +
          route.before +
          ' -> ' +
          route.words +
          ' words via ' +
          route.files.join(', '),
      )
    }
    if (areas.has(key)) {
      continue
    }
    areas.add(key)
    lines.push(`${key}: ${route.before} -> ${route.words} words (largest path ${route.path})`)
  }
  for (const row of report.guides) {
    if (full || row.delta) {
      lines.push(
        `${row.path}: ${row.before} -> ${row.words} words, limit ${row.limit}, examples ${row.examples}`,
      )
    }
  }
  if (full || report.policyChanged) {
    lines.push(
      'Budgets: ' + JSON.stringify(report.budgets),
      'Size exceptions: ' + JSON.stringify(report.exceptions),
    )
  }
  if (full || report.findings.some((i) => i.rule === 'reading-change')) {
    lines.push('Reading triggers: ' + JSON.stringify(report.edges))
  }
  const counts = new Map()
  for (const item of report.findings) {
    const fatal = item.level === 'error' && !item.deferred
    if (!full && !fatal && (item.existing || item.deferred || item.rule === 'budget')) {
      continue
    }
    const count = (counts.get(item.rule) || 0) + 1
    counts.set(item.rule, count)
    if (full || fatal || count <= 4) {
      lines.push(
        `${item.path}:${item.line} ${item.deferred ? 'baseline' : item.level} [${item.rule}] ${item.message}`,
      )
    }
  }
  if (!full) {
    lines.push(
      'Findings by rule: ' +
        JSON.stringify(Object.fromEntries(counts)) +
        ' (pnpm docs:report for all paths)',
    )
  }
  lines.push(report.failures.length + ' blocking documentation findings')
  return lines.join('\n')
}

module.exports = { analyse, render }
