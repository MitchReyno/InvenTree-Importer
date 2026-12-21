const test = require('node:test')
const assert = require('node:assert/strict')
const { checkTarget, compare, inventoryAt } = require('../openspec/verify.cjs')
const current = {
  name: 'bi-011-owner',
  id: 'BI-011',
  previousName: 'owner',
  historical: false,
  decision: 'Planned',
}
const done = {
  ...current,
  historical: true,
  decision: 'Done',
  delivery: { mergedImplementation: '#1', acceptance: 'verified' },
}
const incoming = {
  name: 'bi-077-next',
  id: 'BI-077',
  allocation: { request: '22345678-abcd-4000-8000-000000000000', runId: '1234' },
}
test('archive retains ownership, stale deletion cannot establish a new baseline', () => {
  assert.throws(() => compare([current], []))
  assert.throws(() => compare([current], [{ ...current, name: 'bi-011-reused' }]))
  assert.throws(() => compare([current], [{ ...current, historical: true }]))
  assert.throws(() => compare([done], [current]))
  assert.throws(() => compare([{ name: 'past', historical: true }], []), /Missing owner/)
  assert.throws(() => compare([{ name: 'idea', decision: 'Idea' }], []), /Missing owner/)
  compare([current], [done])
  compare([current], [current])
  assert.throws(() => compare([current], [{ ...current, previousName: 'replacement' }]))
  assert.throws(() => compare([current], [{ name: 'owner' }]))
})
test('new claims use exact provenance and cannot self-declare a historical import', () => {
  assert.throws(() => compare([], [current]))
  assert.throws(() => compare([], [{ ...incoming, allocation: undefined }]))
  assert.throws(() => compare([], [incoming], () => 'BI-078'))
  compare([], [incoming], () => 'BI-077')
  compare([incoming], [incoming], () => assert.fail('old receipt looked up'))
  assert.throws(() =>
    compare([incoming], [{ ...incoming, allocation: { ...incoming.allocation, runId: '999' } }]),
  )
})
test('reject stale merges and old stores', () => {
  assert.throws(() => checkTarget({}, 'base', 'head', 'merge', 'old head'))
  for (const file of [
    'docs/PLANNED_FUNCTIONALITY.md',
    'openspec/register-retired.txt',
    'openspec/changes/new/planning.json',
    'openspec/changes/owner/tasks.md',
  ]) {
    assert.throws(() => inventoryAt(new Map([[file, { mode: '100644' }]])), /Obsolete|Missing/)
  }
})
test('first-parent history rejects damaged ownership until restoration and supports fresh merge and push checks', (t) => {
  const fs = require('node:fs')
  const { execFileSync } = require('node:child_process')
  const { join, dirname } = require('node:path')
  const cwd = fs.mkdtempSync(join(require('node:os').tmpdir(), 'owner-history-'))
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  const env = { ...process.env }
  for (const key of ['GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE']) {
    delete env[key]
  }
  const run = (command, args, extra = {}, input) =>
    execFileSync(command, args, {
      cwd,
      input,
      env: { ...env, ...extra },
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim()
  const git = (...args) => run('git', args)
  const write = (file, value) => {
    fs.mkdirSync(dirname(join(cwd, file)), { recursive: true })
    fs.writeFileSync(join(cwd, file), value)
  }
  const commit = () => {
    git('add', '.')
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'fixture')
    return git('rev-parse', 'HEAD')
  }
  const script = require.resolve('../openspec/verify.cjs')
  const compareTree = (base, head) =>
    run(process.execPath, [
      '-e',
      'console.log(require(process.argv[1]).verifyHistory(process.argv[2],process.argv[3]))',
      script,
      base,
      head,
    ])
  git('init', '-qb', 'main')
  const sequence = 'tooling/openspec/sequence.json'
  for (const file of [
    '.github/workflows/verify-bi.yml',
    '.github/workflows/allocate-bi.yml',
    'tooling/openspec/verify.cjs',
    'tooling/openspec/model.cjs',
    'tooling/openspec/planning.cjs',
    'tooling/openspec/allocation.cjs',
    sequence,
  ]) {
    write(file, '{}')
  }
  const owner = 'openspec/changes/bi-011-owner/.openspec.yaml'
  const source = 'schema: bench-intake\nx-planning:\n  id: BI-011\n  previousName: owner\n'
  write(owner, source)
  const bad = commit()
  assert.throws(() => compareTree(bad, bad), /import inventory/)
  git('switch', '--orphan', 'verified')
  git('checkout', bad, '--', '.')
  const record = git('ls-files', '-s', owner).split(' ')
  const fingerprint = run(
    'git',
    ['hash-object', '--stdin'],
    {},
    '100644 blob ' + record[1] + '\t' + owner,
  )
  const valid = JSON.stringify({ importInventory: fingerprint })
  write(sequence, valid)
  const base = commit()
  git('rm', '-q', owner)
  const damaged = commit()
  assert.throws(() => compareTree(base, damaged), /Restore BI-011/)
  write('openspec/changes/bi-011-other/.openspec.yaml', source.replace('owner', 'other'))
  const reuse = commit()
  assert.throws(() => compareTree(damaged, reuse), /Restore BI-011/)
  git('rm', '-q', 'openspec/changes/bi-011-other/.openspec.yaml')
  write(owner, source)
  const repaired = commit()
  assert.equal(compareTree(reuse, repaired), 'Verified ownership')
  write(sequence, '{"offset":0}')
  const reset = commit()
  assert.throws(() => compareTree(repaired, reset), /protected file/)
  write(sequence, valid)
  const restored = commit()
  assert.equal(compareTree(reset, restored), 'Verified ownership')
  write('tooling/openspec/planning.cjs', 'changed')
  const drift = commit()
  assert.throws(() => compareTree(restored, drift), /protected file/)
  git('switch', '-q', '--detach', repaired)
  git('fetch', '.', restored)
  const push = (sha) =>
    run(process.execPath, [script], { GITHUB_EVENT_NAME: 'push', GITHUB_SHA: sha })
  assert.equal(JSON.parse(push(restored)).base, repaired)
  assert.throws(() => push(reset), /Invalid push/)
})
