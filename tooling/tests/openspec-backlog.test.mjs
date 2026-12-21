import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'
import '../openspec/backlog.test.cjs'
import { inventory, select } from '../openspec/backlog.cjs'

const repo = join(dirname(fileURLToPath(import.meta.url)), '../..')

test('the CLI filters priority and returns exact current owners', () => {
  const cli = (...args) =>
    JSON.parse(
      execFileSync(process.execPath, ['tooling/openspec/backlog.cjs', '--json', ...args], {
        encoding: 'utf8',
      }),
    )
  assert.deepEqual(
    cli('BI-012').map((r) => r.id),
    ['BI-012', 'BI-074'],
  )
  const rows = cli('--priority', 'High')
  assert.ok(rows.every((row) => row.priority === 'High' && !row.historical))
  const history = inventory('.')
  for (const id of ['BI-010', 'BI-026', 'BI-027']) {
    const row = select(history, id)[0]
    assert.ok(row.priorChange)
    assert.deepEqual(
      select(history, row.priorChange).map((r) => r.name),
      [row.priorChange, row.name],
    )
  }
})
test('offline briefs coexist with archived work, stale sidecars are refused', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'brief-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const name of ['idea', 'archive/2026-12-20-old']) {
    const dir = join(root, 'openspec/changes', name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, '.openspec.yaml'), 'schema: bench-intake\n')
    writeFileSync(join(dir, 'README.md'), '# Brief\n')
  }
  const rows = inventory(root)
  assert.deepEqual(
    select(rows).map((r) => r.name),
    ['idea'],
  )
  assert.equal(select(rows, 'old')[0].title, 'Brief')
  assert.equal(select(rows, null, { history: true }).length, 2)
  writeFileSync(join(root, 'openspec/changes/idea/planning.json'), '{}')
  assert.throws(() => inventory(root), /Obsolete/)
})

test('staged backlog validation ignores untracked plans and reads the index', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'backlog-staged-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }
  for (const key of ['GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE']) {
    delete env[key]
  }
  const git = (...args) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8' }).trim()
  const write = (file, text) => {
    mkdirSync(join(root, file, '..'), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  git('init', '-qb', 'main')
  git('config', 'user.name', 'Planner')
  git('config', 'user.email', 'planner@example.invalid')
  write('openspec/changes/idea/.openspec.yaml', 'schema: bench-intake\n')
  write('openspec/changes/idea/README.md', '# Small idea\n')
  write('openspec/changes/archive/.gitkeep', '')
  git('add', '-A')
  git('commit', '-qm', 'fixture')
  mkdirSync(join(root, 'openspec/changes/scratch'), { recursive: true })
  write('openspec/changes/scratch/.openspec.yaml', 'schema: bench-intake\nx-planning: []\n')
  inventory(root, [], { staged: true })
  write('openspec/changes/idea/.openspec.yaml', 'schema: bench-intake\nx-planning: []\n')
  git('add', '--', 'openspec/changes/idea/.openspec.yaml')
  write('openspec/changes/idea/.openspec.yaml', 'schema: bench-intake\n')
  assert.throws(() => inventory(root, [], { staged: true }), /Invalid planning fields/)
  write('openspec/changes/idea/.openspec.yaml', 'schema: bench-intake\n')
  rmSync(join(root, 'openspec/changes/scratch'), { recursive: true, force: true })
  inventory(root)
  assert.throws(
    () =>
      execFileSync(process.execPath, [join(repo, 'tooling/openspec/backlog.cjs'), '--staged'], {
        cwd: root,
        encoding: 'utf8',
      }),
    /Use --staged only with --validate-only/,
  )
})
