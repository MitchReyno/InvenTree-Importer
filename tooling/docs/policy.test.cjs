const test = require('node:test')
const assert = require('node:assert/strict')
const { parse } = require('./markdown.cjs')
const { inspect } = require('./policy.cjs')
// The real budgets, without the repository's exceptions, which name guides these trees lack.
const policy = { ...require('./policy.json'), exceptions: {} }
const scope =
  '# Guide\n\n**Purpose** Help maintainers.\n\n**Include** Local constraints.\n\n**Exclude** General setup.\n\n'
function analyse(files, options = policy) {
  const docs = new Map(
    Object.entries(files)
      .filter(([name]) => name.endsWith('.md'))
      .map(([name, s]) => [name, parse(s)]),
  )
  return inspect(docs, new Set(Object.keys(files)), options)
}
const entry = 'AGENTS.md'
const root = {
  [entry]:
    scope +
    '## Required reading\n\n- **Always** [shared](shared.md)\n- **Frontend tests** [tests](frontend/TESTING.md)',
  'shared.md': scope + '## Required reading\n\n- **Always** [cycle](AGENTS.md)',
  'frontend/TESTING.md': scope,
}
test('missing intermediate README, shared ancestors, sibling isolation and colocated test guide', () => {
  const files = {
    ...root,
    'frontend/README.md': scope,
    'frontend/src/a/README.md': scope,
    'frontend/src/b/README.md': scope,
    'frontend/src/a/ui.test.ts': '',
    'frontend/src/b/view.ts': '',
  }
  const { routes } = analyse(files)
  const a = routes.find((r) => r.path === 'frontend/src/a' && r.kind === 'tests')
  assert.deepEqual([...a.files].sort(), [
    entry,
    'frontend/README.md',
    'frontend/TESTING.md',
    'frontend/src/a/README.md',
    'shared.md',
  ])
  assert.equal(
    analyse({ ...files, 'frontend/README.md': scope + 'two more' }).routes.find(
      (r) => r.key === a.key,
    ).words,
    a.words + 2,
  )
  assert.ok(
    !routes
      .find((r) => r.path === 'frontend/src/a' && r.kind === 'code')
      .files.includes('frontend/TESTING.md'),
  )
})
test('empty scope, placeholders and advisory module size boundary', () => {
  const path = 'frontend/src/a/README.md'
  const check = (body) =>
    analyse({ ...root, [path]: body })
      .issues.filter((i) => i.path === path)
      .map((i) => i.rule)
  assert.ok(check(scope.replace('Help maintainers.', '—')).includes('scope'))
  assert.ok(check(scope + 'TODO').includes('boilerplate'))
  const exact = scope + 'word '.repeat(1500 - parse(scope).words)
  assert.ok(!check(exact).includes('module-size'))
  assert.ok(check(exact + 'word').includes('module-size'))
  assert.ok(!check(scope + 'word '.repeat(70)).includes('long-line'))
})
test('history is advisory and ignores quoted and fenced teaching examples', () => {
  const path = 'frontend/src/a/README.md'
  const { issues } = analyse({
    ...root,
    [path]:
      scope +
      'Previously supported releases need an upgrade.\n\n> Originally in PR #10.\n\n```\nPreviously\n```',
    'openspec/changes/archive/old/notes.md': 'Originally',
  })
  const matches = issues.filter((i) => i.rule === 'history')
  assert.equal(matches.length, 1)
  assert.equal(matches[0].level, 'warning')
})
test('duplicate parent guidance and stranded modules are visible', () => {
  const text = scope + 'repeated '.repeat(82)
  const { issues } = analyse({
    ...root,
    'frontend/src/README.md': text,
    'frontend/src/a/README.md': text,
    'frontend/src/b/code.ts': '',
  })
  for (const rule of ['duplicate', 'stranded']) {
    assert.ok(issues.some((i) => i.rule === rule))
  }
})
test('unknown paths, wildcards and incomplete exception records are rejected', () => {
  for (const exceptions of [
    { '*.md': {} },
    { 'absent.md': { max: 6000, reason: 'x', review: 'y' } },
    { 'AGENTS.md': { max: 2000 } },
  ]) {
    assert.throws(() => analyse(root, { ...policy, exceptions }), /exception/)
  }
})

test('application documentation combines its area and writing triggers without code-only obligations', () => {
  const { routes } = analyse({
    ...root,
    [entry]:
      root[entry] +
      '\n- **Documentation** [writing](DOCUMENTATION.md)\n- **Frontend** [ownership](frontend/ARCHITECTURE.md)',
    'DOCUMENTATION.md': scope,
    'frontend/ARCHITECTURE.md': scope,
    'frontend/README.md': scope,
    'frontend/src/widget.ts': '',
  })
  assert.deepEqual(routes.find((r) => r.key === 'frontend documentation')?.files.sort(), [
    entry,
    'DOCUMENTATION.md',
    'frontend/ARCHITECTURE.md',
    'shared.md',
  ])
})
