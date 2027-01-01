const test = require('node:test')
const assert = require('node:assert/strict')
const { checkTarget, compare, inventoryAt } = require('../openspec/verify.cjs')
function pushEvidence(repo, mode) {
  let sha
  return (path) => {
    if (path.startsWith('actions/workflows/verify-bi.yml/runs?event=push&head_sha=')) {
      sha = path.split('=').at(-1)
      if (mode === 'expired' || mode === sha) return { workflow_runs: [] }
      return {
        workflow_runs: [
          {
            id: 71,
            workflow_id: 462010652,
            path: '.github/workflows/verify-bi.yml',
            head_sha: sha,
            head_branch: 'main',
            event: 'push',
            repository: { full_name: repo },
            head_repository: { full_name: repo },
            status: 'completed',
            conclusion: mode === 'failed' ? 'failure' : 'success',
          },
        ],
      }
    }
    if (path === 'actions/runs/71/jobs')
      return {
        jobs: [
          {
            name: 'verify',
            run_id: 71,
            head_sha: sha,
            conclusion: 'success',
            steps: [
              {
                name: 'Check merge objects with trusted main',
                conclusion: mode === 'skipped' ? 'skipped' : 'success',
              },
            ],
          },
        ],
      }
    throw Error('Unexpected proof read ' + path)
  }
}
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
  assert.throws(() => checkTarget({}, { base: 'base', head: 'head', parents: 'old head' }))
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
  const workflow = fs.readFileSync(join(__dirname, '../../.github/workflows/verify-bi.yml'), 'utf8')
  const olderWorkflow = workflow + '# older\n'
  // The fixture's own list, so that a version listed ahead of its change does not matter here.
  const versions = [olderWorkflow, workflow].map((text) =>
    run('git', ['hash-object', '--stdin'], {}, text),
  )
  const compareTree = (base, head, mode = 'ok') =>
    run(process.execPath, [
      '-e',
      `const get=(${pushEvidence})('${require('../openspec/allocation.cjs').repo}',process.argv[4]);const verifier=require(process.argv[1]);verifier.invocations.splice(0,Infinity,...process.argv.slice(5));console.log(verifier.verifyHistory(process.argv[2],process.argv[3],get))`,
      script,
      base,
      head,
      mode,
      ...versions,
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
  write('.github/workflows/verify-bi.yml', workflow)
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
  const valid = JSON.stringify({
    importInventory: fingerprint,
    workflowId: 123,
    offset: 74,
    definition: 'a'.repeat(40),
  })
  git('rm', '-q', '-f', sequence)
  const parent = commit()
  write(sequence, valid)
  write('.github/workflows/verify-bi.yml', 'changed invocation')
  const changedInvocation = commit()
  assert.throws(() => compareTree(changedInvocation, changedInvocation), /import invocation/)
  git('switch', '-q', '--detach', parent)
  write(sequence, valid)
  const base = commit()
  for (const mode of ['expired', 'failed', 'skipped'])
    assert.throws(() => compareTree(base, base, mode), /verified import push/)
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
  // The verifier may change through review, but not disappear.
  git('switch', '-q', '--detach', restored)
  write('tooling/openspec/verify.cjs', 'improved')
  const improved = commit()
  assert.equal(compareTree(restored, improved), 'Verified ownership')
  write('unrelated', 'later')
  const later = commit()
  assert.equal(compareTree(improved, later), 'Verified ownership')
  // A push runs its own workflow, so no other version may land, even one that looks harmless.
  write('.github/workflows/verify-bi.yml', workflow + '# changed\n')
  const unlisted = commit()
  assert.throws(() => compareTree(later, unlisted), /Unlisted version/)
  write('unrelated', 'after')
  const inherited = commit()
  assert.throws(() => compareTree(unlisted, inherited), /Unlisted version/)
  // An older main holds the older version. A merge built on it may keep that, but not bring it back.
  git('switch', '-q', '--detach', later)
  write('.github/workflows/verify-bi.yml', olderWorkflow)
  const older = commit()
  assert.throws(() => compareTree(later, older), /Unlisted version/)
  write('unrelated', 'on older')
  const onOlder = commit()
  assert.equal(compareTree(older, onOlder), 'Verified ownership')
  write('.github/workflows/verify-bi.yml', workflow)
  assert.equal(compareTree(onOlder, commit()), 'Verified ownership')
  git('switch', '-q', '--detach', later)
  git('rm', '-q', 'tooling/openspec/verify.cjs')
  const unverified = commit()
  assert.throws(() => compareTree(later, unverified), /Restore tooling\/openspec\/verify/)
  git('switch', '-q', '--detach', restored)
  const claim = 'openspec/changes/bi-077-next/.openspec.yaml'
  write(
    claim,
    'schema: bench-intake\nx-planning: ' +
      JSON.stringify({ id: incoming.id, allocation: incoming.allocation }) +
      '\n',
  )
  const introduction = commit()
  const replay = (base, head, number, mode = 'ok') =>
    run(process.execPath, [
      '-e',
      `
    const {repo,workflow}=require(process.argv[1])
    const evidence=(${pushEvidence})(repo,process.argv[6])
    const get=path=>{
      if(path.startsWith('actions/workflows/')||path==='actions/runs/71/jobs')return evidence(path)
      if(path.startsWith('commits/') && path.endsWith('/pulls'))return process.argv[5]==='-1'?[]:[{merged_at:'2026-12-21',base:{ref:'main',repo:{full_name:repo}}}]
      if(path==='contents/'+workflow+'?ref='+'b'.repeat(40)) return {sha:'a'.repeat(40)}
      if(path!=='actions/runs/1234'||!Number(process.argv[5]))throw Error('Missing evidence')
      return {workflow_id:123,repository:{full_name:repo},head_repository:{full_name:repo},id:1234,path:workflow,event:'workflow_dispatch',head_branch:'main',display_title:'BI ${incoming.allocation.request} next',status:'completed',conclusion:'success',head_sha:'b'.repeat(40),run_number:Number(process.argv[5])}
    }
    const verifier=require(process.argv[2])
    verifier.invocations.splice(0,Infinity,...process.argv.slice(7))
    console.log(verifier.verifyHistory(process.argv[3],process.argv[4],get))
  `,
      require.resolve('../openspec/allocation.cjs'),
      script,
      base,
      head,
      String(number),
      mode,
      ...versions,
    ])
  assert.throws(() => replay(introduction, introduction, 4), /Unverified new identity/)
  assert.throws(() => replay(introduction, introduction, 0), /Missing evidence/)
  assert.equal(replay(introduction, introduction, 3), 'Verified ownership')
  git('rm', '-q', claim)
  const removed = commit()
  assert.throws(() => replay(introduction, removed, 3), /Restore BI-077/)
  assert.throws(() => replay(introduction, removed, 0), /Missing evidence/)
  assert.equal(replay(introduction, removed, 4), 'Verified ownership')
  git('switch', '-q', '--detach', introduction)
  const checkpoint = 'tooling/openspec/checkpoint.json'
  const pin = (revision) =>
    JSON.stringify({ revision, inventory: git('rev-parse', revision + ':openspec/changes') })
  write(checkpoint, pin(introduction))
  const accepted = commit()
  assert.throws(() => replay(introduction, accepted, 0), /Missing evidence/)
  assert.throws(() => replay(introduction, accepted, 4), /Unverified new identity/)
  assert.equal(replay(introduction, accepted, 3), 'Verified ownership')
  assert.throws(() => replay(accepted, accepted, -1), /checkpoint/)
  assert.equal(replay(accepted, accepted, 0), 'Verified ownership')
  assert.throws(() => replay(accepted, accepted, 3, accepted), /checkpoint/)
  assert.equal(replay(accepted, accepted, 0, base), 'Verified ownership')
  // Landed with an unlisted workflow, or the first one, a checkpoint's successful push proves nothing.
  // The replay starts at the import again and needs the evidence the checkpoint would have replaced.
  for (const text of [workflow + '# changed\n', olderWorkflow]) {
    git('switch', '-q', '--detach', introduction)
    write('.github/workflows/verify-bi.yml', text)
    const swapped = commit()
    write(checkpoint, pin(swapped))
    const unproven = commit()
    write('.github/workflows/verify-bi.yml', workflow)
    git('rm', '-q', '--cached', checkpoint)
    fs.rmSync(join(cwd, checkpoint))
    const undone = commit()
    assert.throws(() => replay(unproven, undone, 0), /Missing evidence/)
    assert.equal(replay(unproven, undone, 3), 'Verified ownership')
  }
  git('switch', '-q', '--detach', accepted)
  write(checkpoint, pin(accepted))
  const newer = commit()
  assert.equal(replay(newer, newer, 0), 'Verified ownership')
  assert.equal(replay(newer, newer, 0, accepted), 'Verified ownership')
  git('switch', '-q', '--detach', accepted)
  write(checkpoint, pin(base))
  const rollback = commit()
  assert.throws(() => replay(accepted, rollback, 0), /checkpoint/)
  assert.throws(() => replay(rollback, rollback, 0), /checkpoint/)
  git('rm', '-q', checkpoint)
  const deletion = commit()
  assert.throws(() => replay(accepted, deletion, 0), /checkpoint/)
  write(checkpoint, pin(accepted))
  write('unrelated', 'extra')
  const mixed = commit()
  assert.throws(() => replay(accepted, mixed, 0), /checkpoint/)
  write(checkpoint, 'malformed')
  const broken = commit()
  assert.throws(() => replay(broken, broken, 0), /checkpoint/)
  write(checkpoint, pin(introduction))
  const exactRepair = commit()
  assert.equal(replay(broken, exactRepair, 0), 'Verified ownership')
  assert.equal(replay(exactRepair, exactRepair, 0), 'Verified ownership')
  git('switch', '-q', '--detach', repaired)
  git('fetch', '.', restored)
  const push = (sha) =>
    run(
      process.execPath,
      [
        '-e',
        `const allocation=require(process.argv[1]);allocation.api=(${pushEvidence})(allocation.repo);require(process.argv[2]).verify()`,
        require.resolve('../openspec/allocation.cjs'),
        script,
      ],
      { GITHUB_EVENT_NAME: 'push', GITHUB_SHA: sha },
    )
  assert.equal(JSON.parse(push(restored)).base, repaired)
  assert.throws(() => push(reset), /Invalid push/)

  // A pull request branched from `repaired`, while main has moved on to `restored`.
  const mergeOf = (target, head) =>
    git(
      ...['-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit-tree'],
      ...[head + '^{tree}', '-p', target, '-p', head, '-m', 'merge'],
    )
  git('switch', '-q', '--detach', repaired)
  write('feature', 'work')
  const feature = commit()
  git('switch', '-q', '--detach', restored)
  const pullRequest = (
    merge,
    ciHead,
    prHead = feature,
    liveMain = restored,
    laterHead = prHead,
    main = restored,
  ) => {
    git('fetch', '-q', '.', merge, '+' + main + ':refs/remotes/origin/main')
    return run(
      process.execPath,
      [
        '-e',
        `const allocation=require(process.argv[1]);const proof=(${pushEvidence})(allocation.repo);let reads=0
        allocation.api=path=>path==='pulls/9'?{state:'open',base:{ref:'main',sha:'behind',repo:{full_name:allocation.repo}},head:{sha:process.argv[reads++?5:3]}}
          :path==='git/ref/heads/main'?{object:{sha:process.argv[4]}}:proof(path)
        require(process.argv[2]).verify('9')`,
        require.resolve('../openspec/allocation.cjs'),
        script,
        prHead,
        liveMain,
        laterHead,
      ],
      { GITHUB_EVENT_NAME: 'workflow_run', CI_HEAD: ciHead },
    )
  }
  for (const target of [repaired, restored]) {
    const report = JSON.parse(pullRequest(mergeOf(target, feature), feature))
    assert.equal(report.base, target)
    assert.equal(report.head, feature)
  }
  assert.throws(() => pullRequest(mergeOf(repaired, feature), feature, restored), /newer commit/)
  git('rm', '-q', owner)
  const lost = commit()
  git('switch', '-q', '--detach', restored)
  const lostMerge = mergeOf(restored, lost)
  assert.throws(() => pullRequest(lostMerge, lost, lost), /Error: Restore BI-011/)
  // Replaced while it was being checked, it is left to the newer commit's run.
  assert.throws(
    () => pullRequest(lostMerge, lost, lost, restored, feature),
    /Superseded|newer commit/,
  )
  // A checkpoint needs main to still be at its base when the check ends.
  write(checkpoint, pin(restored))
  const pinned = commit()
  git('switch', '-q', '--detach', restored)
  const pinnedMerge = mergeOf(restored, pinned)
  assert.equal(JSON.parse(pullRequest(pinnedMerge, pinned, pinned)).base, restored)
  assert.throws(() => pullRequest(pinnedMerge, pinned, pinned, feature), /Refresh the checkpoint/)
  // Putting back what was there before a broken checkpoint landed does not.
  write(checkpoint, 'broken')
  const brokenMain = commit()
  git('rm', '-q', '-f', checkpoint)
  write('repair', 'repair')
  const repair = commit()
  git('switch', '-q', '--detach', brokenMain)
  const repairMerge = mergeOf(brokenMain, repair)
  assert.equal(
    JSON.parse(pullRequest(repairMerge, repair, repair, feature, repair, brokenMain)).base,
    brokenMain,
  )
  git('switch', '-q', '--detach', restored)
  // Main may have moved since the checkout, as long as it was fetched with the merge.
  git('switch', '-q', '--detach', repaired)
  assert.equal(JSON.parse(pullRequest(mergeOf(restored, feature), feature)).base, restored)
  // A base that main never had proves nothing about main.
  assert.throws(() => pullRequest(mergeOf(drift, feature), feature), /not on main/)
})
