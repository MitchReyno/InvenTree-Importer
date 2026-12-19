import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, copyFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import process from 'node:process'
import '../docs/markdown.test.cjs'
import '../docs/policy.test.cjs'

const docs = resolve(import.meta.dirname, '../docs')
const guide =
  '# Guide\n\n**Purpose** Teach contributors.\n\n**Include** The steps.\n\n**Exclude** Advanced uses.\n\n'
// The title (1), scope (9) and closing paragraph (2) count toward the budget.
function sizedGuide(words) {
  const end = '\n\nLast paragraph.\n'
  return guide + 'word '.repeat(words - 12) + end
}

function repo(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'docs-check-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }
  for (const k of ['GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE']) {
    delete env[k]
  }
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim()
  const write = (name, text) => {
    mkdirSync(dirname(join(cwd, name)), { recursive: true })
    writeFileSync(join(cwd, name), text)
  }
  const run = (expected, ...args) => {
    const out = spawnSync(process.execPath, [join(docs, 'cli.cjs'), ...args], {
      cwd,
      env,
      encoding: 'utf8',
    })
    assert.equal(out.status, expected, out.stdout + out.stderr)
    return out.stdout + out.stderr
  }
  const commit = () => {
    git('add', '-A')
    git('commit', '-qm', 'fixture')
  }
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Reader')
  git('config', 'user.email', 'reader@example.invalid')
  write('tooling/docs/policy.json', '')
  copyFileSync(join(docs, 'policy.json'), join(cwd, 'tooling/docs/policy.json'))
  write(
    'AGENTS.md',
    guide +
      '## Required reading\n\n- **Always** [read](README.md#guide-1)\n\n![example](figure.png)',
  )
  write('README.md', guide + '## Guide\n')
  write('figure.png', 'example')
  write('TESTING.md', sizedGuide(5000))
  commit()
  return { cwd, git, write, run, commit, env }
}
test('staged report ignores unstaged fixes and detects broken inbound anchors and images', (t) => {
  const { write, git, run } = repo(t)
  write('README.md', guide)
  git('rm', '-q', 'figure.png')
  git('add', 'README.md')
  write('README.md', guide + '## Guide\n')
  const output = run(1, '--staged')
  assert.match(output, /README.md#guide-1/)
  assert.match(output, /figure.png/)
  assert.doesNotMatch(run(1), /README.md#guide-1/)
})
test('new, renamed and shrinking guides, invalid metadata and local symlinks', (t) => {
  const { cwd, write, git, run } = repo(t)
  write('TESTING.md', guide + 'word '.repeat(4000))
  git('mv', 'TESTING.md', 'new.md')
  write('new.md', guide + 'word '.repeat(6000))
  write('bad.md', '# No scope')
  git('add', '-A')
  const result = run(1)
  assert.match(result, /budget/)
  assert.match(result, /scope/)
  git('rm', '-qf', 'bad.md')
  write('new.md', guide)
  run(0)
  symlinkSync('../outside.md', join(cwd, 'bad.md'))
  git('add', 'bad.md')
  assert.match(run(1), /bad.md/)
  write('tooling/docs/policy.json', '{}')
  assert.match(run(2), /policy/i)
})
test('report is ordered, read-only and distinguishes missing history from warnings', (t) => {
  const { git, write, run } = repo(t)
  write('README.md', guide + '## Guide\n\nOriginally a guide.\n\n' + 'clear '.repeat(70))
  const before = git('status', '--porcelain')
  assert.match(run(0), /history/)
  const report = JSON.parse(run(0, '--report', '--json'))
  assert.equal(report.guides[0].path, 'TESTING.md')
  assert.equal(git('status', '--porcelain'), before)
  assert.match(run(2, '--base', 'missing'), /history|revision/i)
})

test('report compares revisions without consulting the current working copy', (t) => {
  const { git, write, run, commit } = repo(t)
  write('README.md', guide + '## Guide\n\nMore details here.\n')
  commit()
  write('README.md', 'unstaged')
  const data = JSON.parse(run(0, '--report', '--base', 'HEAD^', '--head', 'HEAD', '--json'))
  assert.equal(data.guides.find((g) => g.path === 'README.md').delta, 3)
  assert.deepEqual(data.failures, [])
  assert.equal(git('diff', '--name-only'), 'README.md')
})

test('CI protects reductions against stale branches, uses the pre-push tip and fails closed without history', (t) => {
  const { git, write, run, commit, env } = repo(t)
  const tip = git('rev-parse', 'HEAD')
  git('switch', '-qc', 'feature')
  write('TESTING.md', sizedGuide(5000) + '\n' + 'extra '.repeat(100))
  commit()
  git('switch', '-q', 'main')
  write('TESTING.md', sizedGuide(4000))
  commit()
  git('merge', '-q', '--no-ff', 'feature', '-m', 'candidate')
  env.GITHUB_EVENT_NAME = 'pull_request'
  assert.match(run(1, '--ci'), /budget.*4000 -> 4100/)
  env.GITHUB_EVENT_NAME = 'push'
  env.DOCS_BEFORE = tip
  run(0, '--ci')
  env.DOCS_BEFORE = 'a'.repeat(40)
  assert.match(run(2, '--ci'), /history/)
  env.DOCS_BEFORE = '0'.repeat(40)
  assert.match(run(2, '--ci'), /non-initial/)
  git('switch', '-qc', 'unchanged', 'HEAD^1')
  write('unrelated.txt', 'hello')
  commit()
  git('switch', '-qc', 'target', 'HEAD^')
  git('merge', '-q', '--no-ff', 'unchanged', '-m', 'candidate')
  env.GITHUB_EVENT_NAME = 'pull_request'
  run(0, '--ci')
})

test('exceptions are visible, bounded and specific to one existing guide', (t) => {
  const { write, run, git } = repo(t)
  const path = 'tooling/docs/policy.json'
  const policy = JSON.parse(git('show', 'HEAD:' + path))
  policy.exceptions['TESTING.md'] = {
    max: 5500,
    reason: 'Shared safety checks',
    review: 'Next tier change',
  }
  write(path, JSON.stringify(policy))
  write('TESTING.md', guide + 'example '.repeat(5100))
  assert.match(run(0), /Shared safety checks/)
  write('TESTING.md', guide + 'example '.repeat(5500))
  assert.match(run(1), /budget 5500/)
  git('rm', '-qf', 'TESTING.md')
  assert.match(run(2), /Invalid size exception/)
})

test('moving the last source file changes both reading paths and warns on the old README', (t) => {
  const { write, run, git, commit } = repo(t)
  write('frontend/src/a/README.md', guide + 'Read before editing.')
  write('frontend/src/a/index.ts', '')
  commit()
  write('frontend/src/b/index.ts', '')
  git('rm', '-q', 'frontend/src/a/index.ts')
  git('add', 'frontend')
  const report = JSON.parse(run(0, '--json'))
  assert.ok(report.findings.some((i) => i.rule === 'stranded' && !i.existing))
  assert.ok(!report.routes.some((r) => r.path === 'frontend/src/a'))
  assert.ok(
    !report.routes
      .find((r) => r.key === 'frontend/src/b code')
      .files.includes('frontend/src/a/README.md'),
  )
})

test('repairs invalid prior policy without discarding the actual guide baseline', (t) => {
  const { write, run, git, commit } = repo(t)
  const path = 'tooling/docs/policy.json'
  const valid = git('show', 'HEAD:' + path)
  const stale = JSON.parse(valid)
  stale.exceptions['docs/missing.md'] = {
    max: 6000,
    reason: 'Long reference',
    review: 'Next revision',
  }
  for (const invalid of [JSON.stringify(stale), '{']) {
    write(path, invalid)
    run(2)
    commit()
    write(path, valid)
    assert.match(run(0), /Invalid base policy/)
    write('TESTING.md', sizedGuide(5001))
    assert.match(run(1), /5000 -> 5001/)
    write('TESTING.md', sizedGuide(5000))
  }
})

test('initial transition includes the frontend root guide once and keeps layout advice conditional', (t) => {
  const { write, git, commit, run } = repo(t)
  const policy = git('show', 'HEAD:tooling/docs/policy.json')
  git('rm', '-q', 'tooling/docs/policy.json', 'TESTING.md')
  write('AGENTS.md', guide + 'Read the frontend guides.')
  write('frontend/README.md', guide + 'Read the [root README](../README.md).')
  write('docs/layout.md', guide)
  commit()
  write('tooling/docs/policy.json', policy)
  write(
    'AGENTS.md',
    guide +
      '## Required reading\n\n- **Always** [shared](README.md)\n- **Frontend** [frontend](frontend/README.md)',
  )
  write(
    'frontend/README.md',
    guide +
      '## Required reading\n\n- **Always** [root](../README.md)\n\nRead [layout](../docs/layout.md) before changing layout.',
  )
  git('add', '-A')
  const report = JSON.parse(run(0, '--json'))
  const route = report.routes.find((r) => r.key === 'frontend tests')
  assert.deepEqual(route.files.sort(), ['AGENTS.md', 'README.md', 'frontend/README.md'])
  assert.equal(
    route.before,
    report.guides.filter((g) => route.files.includes(g.path)).reduce((n, g) => n + g.before, 0),
  )
})

test('unchanged scope, file and anchor errors block CI until repaired', (t) => {
  const { write, run, commit, git, env } = repo(t)
  env.GITHUB_EVENT_NAME = 'push'
  write('docs/old.md', '# Old\n\n[missing](gone.md) and [section](../README.md#gone)\n')
  commit()
  env.DOCS_BEFORE = git('rev-parse', 'HEAD')
  write('unrelated.txt', 'no Markdown changes')
  commit()
  const result = run(1, '--ci')
  assert.match(result, /docs\/old.md:1 error \[scope\]/)
  assert.match(result, /docs\/old.md:3 error \[link\].*gone.md/)
  assert.match(result, /docs\/old.md:3 error \[anchor\].*#gone/)
  write('docs/old.md', guide + '[section](../README.md#guide-1)\n')
  commit()
  env.DOCS_BEFORE = git('rev-parse', 'HEAD')
  write('unrelated.txt', 'another edit')
  commit()
  run(0, '--ci')
})
