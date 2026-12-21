import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  renameSync,
  symlinkSync,
  readFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import process from 'node:process'
import '../openspec/backlog.test.cjs'
import { inventory, select, records } from '../openspec/backlog.cjs'
import { verify, notice, marker, register } from '../openspec/retirement.cjs'

const repo = join(dirname(fileURLToPath(import.meta.url)), '../..')

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'backlog-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }
  for (const k of ['GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE']) {
    delete env[k]
  }
  const git = (...args) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8' }).trim()
  const write = (file, text) => writeFileSync(join(root, file), text)
  for (const dir of ['docs', 'openspec/changes/idea', 'openspec/changes/archive/2026-10-01-old']) {
    mkdirSync(join(root, dir), { recursive: true })
  }
  git('init', '-qb', 'main')
  git('config', 'user.name', 'Planner')
  git('config', 'user.email', 'planner@example.invalid')
  const commit = () => {
    git('add', '-A')
    git('commit', '-qm', 'fixture')
    return git('rev-parse', 'HEAD')
  }
  write('openspec/changes/idea/README.md', '# Small idea')
  write('openspec/changes/archive/2026-10-01-old/proposal.md', '# Earlier plan')
  return { root, write, git, commit }
}

test('brief-only and unregistered work remains visible, archives need explicit history or lookup', (t) => {
  const { root } = fixture(t)
  const rows = inventory(root, [{ name: 'idea', totalTasks: 0, completedTasks: 0 }], [])
  assert.equal(select(rows)[0].title, 'Small idea')
  assert.equal(select(rows).length, 1)
  assert.equal(select(rows, 'old')[0].title, 'Earlier plan')
})

test('fixed pair rejects stale branches, missing notice, marker replacement and inherited damage until exact restoration', (t) => {
  const { root, write, git, commit } = fixture(t)
  const original = '# Old register\n\n## Features\n'
  write(register, original)
  const base = commit()
  git('switch', '-qc', 'stale')
  write(register, original + '#### BI-073 — Other work\n')
  commit()
  git('switch', '-q', 'main')
  const restore = () => {
    write(register, notice(base) + original)
    write(marker, base + '\n')
  }
  restore()
  const cut = commit()
  verify(root, base, cut)
  git('merge', '--no-ff', '-qm', 'stale', 'stale')
  assert.throws(() => verify(root, cut, 'HEAD'))
  restore()
  const repaired = commit()
  verify(root, repaired, repaired)
  for (const damage of [
    () => write(register, original),
    () => write(marker, 'other'),
    () => rmSync(join(root, marker)),
    () => renameSync(join(root, register), join(root, 'moved')),
    () => {
      rmSync(join(root, register))
      symlinkSync('moved', join(root, register))
    },
  ]) {
    damage()
    const bad = commit()
    assert.throws(() => verify(root, bad, bad))
    write('unrelated', 'another ' + bad)
    const inherited = commit()
    assert.throws(() => verify(root, inherited, inherited))
    git('restore', '--source', cut, '--', register, marker)
    const fixed = commit()
    verify(root, fixed, fixed)
  }
  write(register, original)
  write(marker, 'broken')
  commit()
  write(marker, base + '\n')
  const partial = commit()
  assert.throws(() => verify(root, partial, partial))
  restore()
  commit()
  write('next', 'unrelated')
  const clean = commit()
  verify(root, clean, clean)
  assert.throws(() => verify(root, 'missing', 'HEAD'))
})

test('the staged retirement check reads the index rather than HEAD or the working tree', (t) => {
  const { root, write, git, commit } = fixture(t)
  const original = '# Old register\n\n## Features\n'
  write(register, original)
  const base = commit()
  write(register, notice(base) + original)
  write(marker, base + '\n')
  const clean = commit()
  verify(root, clean, clean, { index: true })
  write(register, original)
  git('add', '--', register)
  write(register, notice(base) + original)
  verify(root, clean, clean)
  assert.throws(() => verify(root, clean, clean, { index: true }))
})

test('staged retirement follows main after a pre-retirement branch merges it', (t) => {
  const { root, write, git, commit } = fixture(t)
  const original = '# Old register\n\n## Features\n'
  write(register, original)
  commit()
  git('checkout', '-qb', 'feature')
  write('feature.txt', 'work\n')
  commit()
  git('checkout', '-q', 'main')
  const edited = original + '\nBI-001\n'
  write(register, edited)
  const revision = commit()
  write(register, notice(revision) + edited)
  write(marker, revision + '\n')
  const retired = commit()
  git('checkout', '-q', 'feature')
  git('merge', '--no-ff', '-qm', 'merge main', 'main')
  git('update-ref', 'refs/remotes/origin/main', retired)
  mkdirSync(join(root, 'tooling/openspec'), { recursive: true })
  mkdirSync(join(root, 'tooling/impact-analysis'), { recursive: true })
  writeFileSync(
    join(root, 'tooling/openspec/retirement.cjs'),
    readFileSync(join(repo, 'tooling/openspec/retirement.cjs')),
  )
  writeFileSync(
    join(root, 'tooling/impact-analysis/git.cjs'),
    readFileSync(join(repo, 'tooling/impact-analysis/git.cjs')),
  )
  assert.throws(() => verify(root, 'HEAD', 'HEAD', { index: true }), /Reconcile register changes/)
  execFileSync('node', ['tooling/openspec/retirement.cjs', '--staged'], { cwd: root })
  write(register, original)
  git('add', '--', register)
  assert.throws(
    () => execFileSync('node', ['tooling/openspec/retirement.cjs', '--staged'], { cwd: root }),
    (error) => /Restore the original retirement marker/.test(String(error.stderr)),
  )
})

test('staged retirement falls back to main, then HEAD, when origin/main is missing', (t) => {
  const { root, write, git, commit } = fixture(t)
  const original = '# Old register\n\n## Features\n'
  write(register, original)
  const base = commit()
  write(register, notice(base) + original)
  write(marker, base + '\n')
  commit()
  mkdirSync(join(root, 'tooling/openspec'), { recursive: true })
  mkdirSync(join(root, 'tooling/impact-analysis'), { recursive: true })
  writeFileSync(
    join(root, 'tooling/openspec/retirement.cjs'),
    readFileSync(join(repo, 'tooling/openspec/retirement.cjs')),
  )
  writeFileSync(
    join(root, 'tooling/impact-analysis/git.cjs'),
    readFileSync(join(repo, 'tooling/impact-analysis/git.cjs')),
  )
  execFileSync('node', ['tooling/openspec/retirement.cjs', '--staged'], { cwd: root })
  git('branch', '-m', 'trunk')
  execFileSync('node', ['tooling/openspec/retirement.cjs', '--staged'], { cwd: root })
})

test('staged backlog validation ignores untracked plans and reads the index', (t) => {
  const { root, write, git, commit } = fixture(t)
  write(register, '# Register\n')
  write('openspec/changes/archive/.gitkeep', '')
  commit()
  mkdirSync(join(root, 'openspec/changes/scratch'))
  write('openspec/changes/scratch/planning.json', '{"decision":"Nope"}')
  inventory(root, [], [], { staged: true })
  write('openspec/changes/idea/planning.json', '{"decision":"Nope"}')
  git('add', '--', 'openspec/changes/idea/planning.json')
  write('openspec/changes/idea/planning.json', '{}')
  assert.throws(() => inventory(root, [], [], { staged: true }), /invalid decision/)
})

test('the initial transition cannot freeze an edited register or become trusted after a later commit', (t) => {
  const { root, write, commit } = fixture(t)
  write(register, '# Original\n')
  const base = commit()
  write(marker, base + '\n')
  write(register, notice(base) + '# Altered\n')
  const bad = commit()
  assert.throws(() => verify(root, base, bad))
  assert.throws(() => verify(root, bad, bad))
})

test('a concurrent addition requires a refreshed source, and shallow history cannot bless a marker', (t) => {
  const { root, git, write, commit } = fixture(t)
  write(register, '# Original\n')
  const base = commit()
  write(register, '# Original\n\nBI-073\n')
  const target = commit()
  write(marker, base + '\n')
  write(register, notice(base) + '# Original\n')
  const stale = commit()
  assert.throws(() => verify(root, target, stale), /Reconcile/)
  git('switch', '-qc', 'refresh', target)
  write(marker, target + '\n')
  write(register, notice(target) + '# Original\n\nBI-073\n')
  const fixed = commit()
  verify(root, target, fixed)
  write('.git/shallow', fixed + '\n')
  assert.throws(() => verify(root, fixed, fixed), /history/)
})

test('missing owners, invented IDs and changed historical identities fail', (t) => {
  const { root, write } = fixture(t)
  const record = { id: 'BI-001', name: 'idea' }
  assert.throws(() => inventory(root, [], [record]), /owner/)
  write('openspec/changes/idea/planning.json', JSON.stringify({ legacyIds: ['BI-001'] }))
  assert.throws(() => inventory(root, [], [{ ...record, name: 'another' }]), /reassignment/)
  assert.throws(() => inventory(root, [], []), /unknown legacy/i)
})

test('an archived implementation can have a distinct active qualification owner only with exact provenance', (t) => {
  const { root, write } = fixture(t)
  const legacy = [{ id: 'BI-026', name: 'old' }]
  const record = { legacyIds: ['BI-026'], decision: 'In progress', priorChange: 'old' }
  const update = (data) => write('openspec/changes/idea/planning.json', JSON.stringify(data))
  update(record)
  assert.equal(select(inventory(root, [], legacy), 'BI-026')[0].name, 'idea')
  update({ ...record, priorChange: 'older' })
  assert.throws(() => inventory(root, [], legacy), /prior change/)
  update(record)
  assert.throws(() => inventory(root, [], [{ ...legacy[0], closed: true }]), /reassignment/)
})

test('cancelled briefs stay available for lookup but cannot satisfy prerequisites', (t) => {
  const { root, write } = fixture(t)
  write('openspec/changes/idea/planning.json', '{"decision":"Cancelled"}')
  const rows = inventory(root, [], [])
  assert.equal(select(rows).length, 0)
  assert.equal(select(rows, 'idea')[0].decision, 'Cancelled')
  assert.equal(select(rows, undefined, true).length, 2)
})

test('BI-073 remains a historical lookup until the exact owner from #1092 arrives', (t) => {
  const { root, write } = fixture(t)
  const history = records('## Features\n')
  const reserved = select(inventory(root, [], history), 'BI-073')[0]
  assert.equal(reserved.historical, true)
  assert.match(reserved.path, /9336506bd/)
  assert.equal(reserved.decision, undefined)
  write('openspec/changes/idea/planning.json', '{"legacyIds":["BI-073"]}')
  assert.throws(() => inventory(root, [], history), /reassignment/)
  write('openspec/changes/idea/planning.json', '{}')
  mkdirSync(join(root, 'openspec/changes/read-proposals-per-lot'))
  write('openspec/changes/read-proposals-per-lot/README.md', '# Read proposals per lot')
  write(
    'openspec/changes/read-proposals-per-lot/planning.json',
    '{"legacyIds":["BI-073"],"decision":"Proposed"}',
  )
  const owner = select(inventory(root, [], history), 'BI-073')[0]
  assert.equal(owner.name, 'read-proposals-per-lot')
  assert.equal(owner.historical, false)
  assert.equal(owner.decision, 'Proposed')
  const included = records(
    '## Features\n#### BI-073 — Read proposal values per lot\n- Change: `read-proposals-per-lot`\n- Status: Proposed\n',
  )
  assert.deepEqual(select(inventory(root, [], included), 'BI-073'), [owner])
})

test('archiving unfinished migrated work needs a live owner or explicit terminal decision', (t) => {
  const { root, write } = fixture(t)
  const legacy = [{ id: 'BI-029', name: 'idea' }]
  const dir = 'openspec/changes/archive/2026-12-19-idea'
  const migrated = { legacyIds: ['BI-029'], decision: 'In progress' }
  write('openspec/changes/idea/planning.json', JSON.stringify(migrated))
  renameSync(join(root, 'openspec/changes/idea'), join(root, dir))
  assert.throws(() => inventory(root, [], legacy), /unfinished/i)
  const update = (data) => write(dir + '/planning.json', JSON.stringify({ ...migrated, ...data }))
  update({ decision: 'Blocked', blocker: 'Waiting for approval' })
  assert.throws(() => inventory(root, [], legacy), /unfinished/i)
  update({ decision: 'Done' })
  assert.throws(() => inventory(root, [], legacy), /acceptance evidence/)
  update({
    decision: 'Done',
    delivery: { mergedImplementation: '#100', acceptance: 'Accepted by owner' },
  })
  assert.equal(select(inventory(root, [], legacy), 'BI-029')[0].decision, 'Done')
  update({ decision: 'Cancelled' })
  assert.equal(select(inventory(root, [], legacy), 'BI-029')[0].decision, 'Cancelled')
})

test('successive transfers must trace archived owners to the original identity without gaps or cycles', (t) => {
  const { root, write } = fixture(t)
  const legacy = [{ id: 'BI-010', name: 'old' }]
  const first = 'openspec/changes/archive/2026-12-01-first'
  const second = 'openspec/changes/archive/2026-12-02-second'
  for (const dir of [first, second]) mkdirSync(join(root, dir))
  const transfer = (dir, priorChange) =>
    write(dir + '/planning.json', JSON.stringify({ priorChange }))
  transfer(first, 'old')
  transfer(second, 'first')
  write(
    'openspec/changes/idea/planning.json',
    JSON.stringify({
      priorChange: 'second',
      legacyIds: ['BI-010'],
      decision: 'Blocked',
      blocker: 'Needs a decision',
    }),
  )
  const lookup = () => select(inventory(root, [], legacy), 'BI-010')[0]
  assert.equal(lookup().name, 'idea')
  for (const broken of ['missing', 'first', 'second', 'idea']) {
    transfer(first, broken)
    assert.throws(lookup, /prior|reassignment|cycle/i)
  }
  transfer(first, 'old')
  assert.equal(lookup().decision, 'Blocked')
})

test('archival rules also apply to decisions made after BI retirement', (t) => {
  const { root, write } = fixture(t)
  write(
    'openspec/changes/idea/planning.json',
    JSON.stringify({ decision: 'Blocked', blocker: 'Waiting for approval' }),
  )
  renameSync(
    join(root, 'openspec/changes/idea'),
    join(root, 'openspec/changes/archive/2026-12-19-idea'),
  )
  assert.throws(() => inventory(root, [], []), /unfinished/i)
  write(
    'openspec/changes/archive/2026-12-19-idea/planning.json',
    JSON.stringify({ evidence: 'Partial delivery' }),
  )
  assert.equal(select(inventory(root, [], []), 'idea')[0].historical, true)
})
