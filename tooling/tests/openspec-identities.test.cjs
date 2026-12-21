const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { execFileSync } = require('node:child_process')
function project(t) {
  const cwd = fs.mkdtempSync(join(tmpdir(), 'identity-'))
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  fs.mkdirSync(join(cwd, 'openspec/changes/bi-074-start'), { recursive: true })
  return cwd
}
test('a local maximum collides across checkouts but independent runs do not', (t) => {
  const roots = [project(t), project(t)]
  const guesses = roots.map(
    (root) =>
      Math.max(
        ...fs.readdirSync(join(root, 'openspec/changes')).map((n) => Number(n.split('-')[1])),
      ) + 1,
  )
  assert.deepEqual(guesses, [75, 75])
  const { identifier } = require('../openspec/allocation.cjs')
  assert.deepEqual(
    [1, 3].map((run) => identifier(74, run)),
    ['BI-075', 'BI-077'],
  )
})
test('native creation accepts plain offline changes and refuses uppercase', (t) => {
  const cwd = project(t)
  const create = (name) =>
    execFileSync('openspec', ['new', 'change', name], {
      cwd,
      stdio: 'pipe',
      env: { ...process.env, OPENSPEC_TELEMETRY: '0' },
    })
  assert.throws(() => create('BI-099-some-example-change'), /lowercase|kebab|invalid/i)
  create('plain-example')
  assert.deepEqual(fs.readdirSync(join(cwd, 'openspec/changes/plain-example')), ['.openspec.yaml'])
})
const { allocate, identifier, repo, workflow } = require('../openspec/allocation.cjs')
const { create } = require('../openspec/create.cjs')
const config = { workflowId: 11, definition: 'a'.repeat(40), offset: 74 }
const request = '12345678-abcd-4000-8000-000000000000'
const proof = { request, runId: '101' }
function github(overrides = {}) {
  const state = { calls: 0, request, slug: 'sample' }
  return {
    state,
    log: () => {},
    wait: async () => {},
    get(path, body) {
      if (path.startsWith('git/trees')) {
        return { tree: [{ path: workflow, sha: config.definition }] }
      }
      if (path.endsWith('/dispatches')) {
        state.calls++
        Object.assign(state, body.inputs)
        return { workflow_run_id: 101 }
      }
      if (path.startsWith('contents/')) {
        return { sha: config.definition }
      }
      assert.equal(path, 'actions/runs/101')
      return {
        id: 101,
        workflow_id: 11,
        path: workflow,
        repository: { full_name: repo },
        head_repository: { full_name: repo },
        head_branch: 'main',
        head_sha: 'b'.repeat(40),
        event: 'workflow_dispatch',
        display_title: 'BI ' + state.request + ' ' + state.slug,
        status: 'completed',
        conclusion: 'success',
        run_number: 3,
        ...overrides,
      }
    },
  }
}
test('only the exact successful dispatch counts, including on resume', async () => {
  const service = github()
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await allocate('sample', config, proof, service), {
      id: 'BI-077',
      allocation: proof,
    })
  }
  assert.equal(service.state.calls, 0)
  for (const bad of [
    { conclusion: 'failure' },
    { conclusion: 'cancelled' },
    { repository: {} },
    { id: 102 },
    { workflow_id: 12 },
    { head_branch: 'other' },
    { display_title: 'wrong' },
    { path: 'other' },
    { event: 'push' },
    { status: 'queued' },
    { run_number: 0 },
  ]) {
    await assert.rejects(allocate('sample', config, proof, github(bad)))
  }
  await assert.rejects(allocate('sample', { ...config, definition: 'different' }, proof, service))
  for (const reason of ['lost response', 'expired', 'permission denied']) {
    let calls = 0
    await assert.rejects(
      allocate('sample', config, reason === 'lost response' ? undefined : proof, {
        log: () => {},
        get() {
          calls++
          throw Error(reason)
        },
      }),
    )
    assert.equal(calls, 1)
  }
  assert.equal(identifier(74, 925), 'BI-999')
  assert.equal(identifier(74, 926), 'BI-1000')
})
test('publish one scaffold, resume it and refuse conflicting writers', async (t) => {
  const root = fs.realpathSync(project(t))
  const git = (...args) => execFileSync('git', args, { cwd: root })
  git('init', '-qb', 'main')
  git('remote', 'add', 'origin', 'https://github.com/' + repo)
  const service = github()
  await assert.rejects(create(root, 'sample', {}, null, service))
  await assert.rejects(create(root, 'sample', { store: 'elsewhere' }, config, service))
  await create(root, 'offline', { 'no-bi': true })
  const first = create(root, 'sample', { goal: 'example' }, config, service)
  await assert.rejects(create(root, 'sample', {}, config, service), /EEXIST/)
  const name = await first
  assert.equal(name, 'bi-077-sample')
  assert.match(
    fs.readFileSync(join(root, 'openspec/changes', name, '.openspec.yaml'), 'utf8'),
    /goal: example/,
  )
  assert.equal(
    await create(
      root,
      'sample',
      { 'run-id': '101', request: service.state.request },
      config,
      service,
    ),
    name,
  )
  await assert.rejects(create(root, 'sample', {}, config, service), /owner/)
  assert.equal(service.state.calls, 1)
})
const { inventory, select } = require('../openspec/backlog.cjs')
test('legacy inventory misses YAML-only identities', (t) => {
  const root = project(t)
  fs.writeFileSync(
    join(root, 'openspec/changes/bi-074-start/.openspec.yaml'),
    'schema: bench-intake\nx-planning:\n  id: BI-074\n',
  )
  assert.throws(() => select(inventory(root, [], []), 'BI-074'), /Unknown/)
  const { readPlanning } = require('../openspec/planning.cjs')
  assert.equal(readPlanning(root)[0].id, 'BI-074')
})
const { parse, render, edit, owners, lookup, readPlanning } = require('../openspec/planning.cjs')
test('round trips comments and extensions without trusting stale input', (t) => {
  const source =
    'schema: bench-intake\n# foreign\nx-other: 5\nx-planning:\n  size: S # old\n  intent: keep\n'
  const note = 'M — details: # 12\npriority: High'
  const next = { size: 'M', intent: 'keep', conditions: 'once accepted' }
  const printed = render(source, next, note)
  assert.deepEqual(parse(printed), next)
  const file = join(project(t), 'sample.yaml')
  fs.writeFileSync(file, printed)
  edit(file, printed, { ...next, size: 'L' })
  assert.throws(() => edit(file, printed, next), /Stale/)
  const removed = render(fs.readFileSync(file, 'utf8'), { intent: 'keep' })
  for (const key of [
    '# old',
    '# foreign',
    'x-other: 5',
    '# planning.json estimate: M — details: # 12',
    '# priority: High',
  ]) {
    assert.ok(removed.includes(key), removed)
  }
  for (const invalid of [
    'a: 1\na: 2',
    '---\na: 1\n---\na: 2',
    'x: !custom yes',
    'x: &a [1]\ny: *a',
    'x-planning: {id: BI-000}',
    'x-planning: {id: BI-0010}',
    'x-planning: {unknown: true}',
    'x: ' + 'x'.repeat(131072),
  ]) {
    assert.throws(() => parse(invalid))
  }
})
test('lookup follows unfinished owners and keeps replacements separate', () => {
  const initial = { name: 'bi-012-start', id: 'BI-012', previousName: 'start', historical: true }
  const middle = { name: 'middle', priorChange: initial.name, historical: true }
  const end = { name: 'bi-091-end', id: 'BI-091', priorChange: 'middle', priority: 'High' }
  const rows = owners([initial, middle, end])
  for (const name of [initial.name, 'start', 'BI-012']) {
    assert.deepEqual(lookup(rows, name), [initial, middle, end])
  }
  assert.deepEqual(lookup(rows, null, { priority: 'High' }), [end])
  assert.throws(() => owners([initial, middle, { name: 'fork', priorChange: initial.name }]))
  assert.throws(() => owners([initial, { ...middle, priorChange: 'absent' }]))
  assert.throws(() => owners([initial, middle, { ...end, prerequisites: [initial.name] }]))
  assert.throws(() => owners([{ name: 'bi-012-x' }]))
  assert.throws(() => owners([{ name: 'bi-012-bi-013-x', id: 'BI-012' }]))
})
const { plan } = require('../openspec/migration.cjs')
test('rehearse the full import twice and compare to independent legacy lookup', (t) => {
  const { records } = require('../openspec/backlog.cjs')
  const { register } = require('../openspec/retirement.cjs')
  const root = join(__dirname, '../..')
  const moves = plan(root, '2026-12-21')
  assert.deepEqual(plan(root, '2026-12-21'), moves)
  const original = inventory(root, [], records(fs.readFileSync(join(root, register), 'utf8')))
  const tmp = project(t)
  fs.rmdirSync(join(tmp, 'openspec/changes/bi-074-start'))
  for (const move of moves) {
    fs.mkdirSync(join(tmp, move.to), { recursive: true })
    fs.writeFileSync(join(tmp, move.to, '.openspec.yaml'), move.yaml)
  }
  const rows = readPlanning(tmp)
  assert.equal(rows.length, original.length)
  for (const old of original) {
    const row = lookup(rows, old.name)[0]
    assert.deepEqual(row.legacyIds, old.legacyIds ?? [])
    if (row.id) {
      assert.equal(lookup(rows, row.id)[0], row)
    } else {
      assert.equal(row.path, old.path)
    }
    for (const key of [
      'decision',
      'delivery',
      'priority',
      'intent',
      'blocker',
      'evidence',
      'size',
    ]) {
      if (key in old) {
        assert.deepEqual(row[key], old[key])
      }
    }
    if (old.estimate) {
      assert.ok(
        fs.readFileSync(join(tmp, row.path, '.openspec.yaml'), 'utf8').includes(old.estimate),
      )
    }
    if (old.conditions) {
      assert.ok(row.conditions.includes(old.conditions))
    }
    for (const key of ['priorChange', 'replacement']) {
      if (old[key]) {
        assert.equal(row[key], lookup(rows, old[key])[0].name)
      }
    }
    assert.deepEqual(
      row.prerequisites,
      old.prerequisites?.map((name) => lookup(rows, name)[0].name),
    )
  }
  assert.equal(lookup(rows, 'BI-012').at(-1).id, 'BI-074')
  assert.equal(lookup(rows, 'BI-007')[0].decision, 'Cancelled')
  assert.equal(lookup(rows, 'BI-073')[0].previousName, 'read-proposals-per-lot')
})
test('pinned OpenSpec lifecycle retains extension and comments', (t) => {
  const cwd = project(t)
  const cli = (...args) =>
    execFileSync('openspec', args, {
      cwd,
      encoding: 'utf8',
      stdio: 'pipe',
      env: { ...process.env, OPENSPEC_TELEMETRY: '0' },
    })
  fs.cpSync('openspec/schemas', join(cwd, 'openspec/schemas'), { recursive: true })
  const name = 'bi-099-probe'
  cli('new', 'change', name, '--schema', 'bench-intake')
  const dir = join(cwd, 'openspec/changes', name)
  const file = join(dir, '.openspec.yaml')
  fs.copyFileSync('openspec/changes/identify-openspec-changes/.openspec.yaml', file)
  for (const artifact of ['proposal.md', 'design.md', 'notes.md']) {
    fs.copyFileSync('openspec/changes/identify-openspec-changes/' + artifact, join(dir, artifact))
  }
  fs.writeFileSync(join(dir, 'tasks.md'), '- [x] Probe\n')
  const bytes = render(fs.readFileSync(file, 'utf8'), { id: 'BI-099', size: 'M' }, 'Probe only')
  fs.writeFileSync(file, bytes)
  assert.match(cli('list', '--json'), /bi-099-probe/)
  cli('status', '--change', name, '--json')
  cli('instructions', 'apply', '--change', name, '--json')
  cli('validate', name, '--strict')
  cli('archive', name, '--yes', '--skip-specs')
  const archive = join(cwd, 'openspec/changes/archive')
  assert.equal(
    fs.readFileSync(join(archive, fs.readdirSync(archive)[0], '.openspec.yaml'), 'utf8'),
    bytes,
  )
})
const { checkTarget, confirmTarget, transition, entry, policy } = require('../openspec/verify.cjs')
test('only an intact main invocation may verify a fresh merge', () => {
  const pr = {
    state: 'open',
    base: { repo: { full_name: repo }, ref: 'main', sha: 'base' },
    head: { sha: 'head' },
  }
  const target = { base: 'base', head: 'head', merge: 'merge', parents: 'base head' }
  const refs = []
  let live = 'merge'
  const get = (path) => {
    refs.push(path)
    if (path === 'pulls/1124') return pr
    assert.equal(path, 'git/ref/pull/1124/merge')
    return { object: { type: 'commit', sha: live } }
  }
  confirmTarget('1124', target, 'head', get)
  confirmTarget('1124', target, undefined, get)
  assert.equal(refs.length, 4)
  assert.throws(() => confirmTarget('1124', target, 'wrong', get), /Stale/)
  live = 'updated'
  assert.throws(() => confirmTarget('1124', target, 'head', get), /Stale/)
  assert.throws(
    () => confirmTarget('1124', target, 'head', (path) => (path === 'pulls/1124' ? pr : {})),
    /Stale/,
  )
  for (const values of [
    ['old', 'head', 'merge', 'old head'],
    ['base', 'head', 'other', 'base head'],
    ['base', 'head', 'merge', 'head base'],
  ]) {
    assert.throws(() => checkTarget(pr, ...values, 'merge'))
  }
  const yaml = require('yaml').parse(fs.readFileSync(entry, 'utf8'))
  assert.equal(yaml.on.pull_request_target, undefined)
  assert.deepEqual(yaml.on.workflow_run, { workflows: ['CI'], types: ['completed'] })
  assert.match(yaml.jobs.verify.if, /workflow_run.event == 'pull_request'/)
  assert.match(yaml.jobs.verify.steps.at(-1).env.CI_HEAD, /workflow_run.head_sha/)
  assert.match(yaml.jobs.verify.steps[0].with.ref, /refs\/heads\/main/)
  assert.ok(yaml.on.workflow_dispatch.inputs.pr.required)
  assert.equal(yaml.jobs.verify.steps.at(-1).if, undefined)
  assert.match(yaml.jobs.verify.steps.at(-1).run, /node tooling\/openspec\/verify.cjs/)
  assert.deepEqual(Object.values(yaml.permissions), ['read', 'read', 'read'])
  const script = 'tooling/openspec/verify.cjs'
  const { marker, register } = require('../openspec/retirement.cjs')
  const original = { mode: '100644', oid: config.definition }
  const base = new Map([entry, workflow, script, marker, register].map((name) => [name, original]))
  assert.equal(transition(base, base), 'Dormant')
  for (const name of [entry, workflow, script]) {
    const altered = new Map(base)
    altered.delete(name)
    assert.throws(() => transition(base, altered))
    altered.set(name, { ...original, oid: 'changed' })
    assert.throws(() => transition(base, altered))
  }
  const moves = plan(join(__dirname, '../..'), '2026-12-21')
  const candidate = new Map(base)
  candidate.delete(marker)
  candidate.delete(register)
  candidate.set(policy, JSON.stringify({ ...config, date: '2026-12-21' }))
  candidate.set(script, { mode: '100644', oid: 'post-cutover' })
  for (const move of moves) {
    candidate.set(move.to + '/.openspec.yaml', move.yaml)
  }
  const verify = () =>
    transition(
      base,
      candidate,
      (files, path) => files.get(path),
      () => moves,
    )
  assert.equal(verify(), 'Verified transition')
  const record = moves.find((move) => move.from.includes('/archive/'))
  base.set(record.from + '/notes.md', original)
  assert.throws(verify, /artifact/)
  candidate.set(record.to + '/notes.md', { mode: '120000' })
  assert.throws(verify, /artifact/)
  candidate.set(record.to + '/notes.md', original)
  assert.equal(verify(), 'Verified transition')
  const first = moves[0]
  candidate.set(first.to + '/.openspec.yaml', 'edited')
  assert.throws(verify, /Unreconciled/)
  candidate.set(first.to + '/.openspec.yaml', first.yaml)
  candidate.set(first.to + '/planning.json', '{}')
  assert.throws(verify, /Obsolete/)
})
test('push verification reads the before checkout and only fetches candidate objects', (t) => {
  const cwd = project(t)
  const env = { ...process.env, GITHUB_EVENT_NAME: 'push' }
  for (const key of ['GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE']) {
    delete env[key]
  }
  const git = (...args) =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim()
  const { marker, register } = require('../openspec/retirement.cjs')
  for (const name of [entry, workflow, marker, register, 'tooling/openspec/verify.cjs']) {
    const file = join(cwd, name)
    fs.mkdirSync(require('node:path').dirname(file), { recursive: true })
    fs.writeFileSync(file, 'base')
  }
  git('init', '-qb', 'main')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'base')
  git('switch', '-c', 'candidate')
  fs.writeFileSync(join(cwd, 'readme'), 'test')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'candidate')
  env.GITHUB_SHA = git('rev-parse', 'HEAD')
  git('switch', 'main')
  git('fetch', '.', 'candidate')
  const run = () =>
    execFileSync(process.execPath, [require.resolve('../openspec/verify.cjs')], {
      cwd,
      env,
      encoding: 'utf8',
      stdio: 'pipe',
    })
  assert.equal(JSON.parse(run()).result, 'Dormant')
  env.GITHUB_SHA = git('rev-parse', 'main')
  assert.throws(run, /Invalid push/)
})
test('failed staging releases its claim and a known run can be resumed', async (t) => {
  const root = fs.realpathSync(project(t))
  const git = (...args) => execFileSync('git', args, { cwd: root })
  git('init', '-qb', 'main')
  git('remote', 'add', 'origin', 'https://github.com/' + repo)
  const service = github()
  const original = service.get
  let checked = false
  service.get = (path, body) => {
    if (path.startsWith('git/trees')) {
      if (checked) {
        throw Error('interrupted')
      }
      checked = true
    }
    return original(path, body)
  }
  await assert.rejects(create(root, 'sample', {}, config, service), /interrupted/)
  assert.deepEqual(fs.readdirSync(join(root, 'openspec')), ['changes'])
  service.get = original
  const result = await create(
    root,
    'sample',
    { request: service.state.request, 'run-id': '101' },
    config,
    service,
  )
  assert.equal(result, 'bi-077-sample')
  assert.equal(service.state.calls, 1)
})
test('publication never exposes an empty directory or replaces a competing claim', (t) => {
  const { spawnSync } = require('node:child_process')
  const root = project(t)
  const source = join(root, 'staged')
  const destination = join(root, 'published')
  fs.mkdirSync(source)
  fs.writeFileSync(join(source, '.openspec.yaml'), 'schema: spec-driven')
  const helper = join(__dirname, '../openspec/publish.py')
  const publish = () =>
    execFileSync('python3', ['-I', helper, source, destination], { stdio: 'pipe' })
  fs.mkdirSync(destination)
  assert.throws(publish)
  fs.rmdirSync(destination)
  const result = spawnSync(process.execPath, [
    '-e',
    `
 const fs=require('node:fs')
 const run=require('node:child_process').execFileSync
 run('python3',['-I',...process.argv.slice(1)])
 process.kill(process.pid,'SIGKILL')`,
    helper,
    source,
    destination,
  ])
  assert.equal(result.signal, 'SIGKILL')
  assert.equal(fs.readFileSync(join(destination, '.openspec.yaml'), 'utf8'), 'schema: spec-driven')
})
