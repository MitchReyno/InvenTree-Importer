const test = require('node:test')
const assert = require('node:assert/strict')
const { resolve, posix } = require('node:path')

const SPECS = resolve(__dirname, '../deployment/keeper/container-specs.mjs')
const RUN = '0f8fad5b-d9cb-469f-a165-70867728950e'
const GUEST = '/home/lima/bench-intake-guest'
const TURN = `/var/lib/bench-turn-keeper/turns/${RUN}`

async function toolTurn(route, delivery = 'file') {
  const { toolTurn } = await import(SPECS)
  return toolTurn({
    runId: RUN,
    route,
    guestDir: GUEST,
    image: 'runner:test',
    delivery,
    turnDir: TURN,
    seccomp: `${GUEST}/browser-seccomp.json`,
  })
}

/** Every host path a container binds, read from its exact arguments. */
function bindSources(args) {
  const sources = []
  args.forEach((flag, index) => {
    const value = args[index + 1] ?? ''
    if (flag === '--volume' || flag === '-v') {
      sources.push(value.split(':')[0])
    } else if (flag === '--mount') {
      const fields = Object.fromEntries(value.split(',').map((field) => field.split('=')))
      sources.push(fields.src ?? fields.source ?? '')
    }
  })
  return sources
}

/** Whether binding `source` exposes `target`: the same path, a parent of it or a path inside it. */
function exposes(source, target) {
  const a = posix.normalize(source).replace(/\/$/, '')
  const b = posix.normalize(target).replace(/\/$/, '')
  return a === b || b.startsWith(a + '/') || a.startsWith(b + '/')
}

test('file delivery reaches only the tool worker', async () => {
  for (const route of ['claude', 'codex']) {
    const spec = await toolTurn(route)
    assert.ok(spec.worker.args.includes('INTAKE_VM_EVIDENCE_DELIVERY=file'))
    assert.ok(!spec.peer.args.join(' ').includes('INTAKE_VM_EVIDENCE_DELIVERY'))
    assert.ok(!spec.egress.args.join(' ').includes('INTAKE_VM_EVIDENCE_DELIVERY'))
  }
})

test('the policy is writable by the supervisor, readable by egress only, and never exposed to the worker', async () => {
  for (const route of ['claude', 'codex']) {
    const spec = await toolTurn(route)
    const policy = `${TURN}/policy`
    assert.ok(spec.peer.args.includes(`${policy}:/run/policy`))
    assert.ok(spec.egress.args.includes(`${policy}:/run/policy:ro`))
    const sources = bindSources(spec.worker.args)
    assert.ok(sources.length > 0)
    for (const source of sources) {
      assert.ok(!exposes(source, policy), `worker binds ${source}`)
    }
    assert.ok(!spec.worker.args.join(' ').includes('/run/policy'))
  }
})

test('the exposure check sees through equivalent paths', () => {
  const policy = '/run/x/turn/policy'
  for (const source of [
    policy,
    policy + '/../policy',
    '/run/x/turn',
    policy + '/p.json',
    policy + '/./',
  ]) {
    assert.ok(exposes(source, policy), source)
  }
  assert.ok(!exposes('/run/x/turn/rpc', policy))
})

test('only the peer binds the reap directory and the pairing identity', async () => {
  const spec = await toolTurn('claude')
  for (const [name, args] of Object.entries({
    worker: spec.worker.args,
    egress: spec.egress.args,
  })) {
    const sources = bindSources(args)
    assert.ok(!sources.some((source) => exposes(source, `${TURN}/reap`)), name)
    assert.ok(!sources.some((source) => exposes(source, `${GUEST}/guest`)), name)
  }
  assert.ok(spec.peer.args.includes(`${TURN}/reap:/run/reap`))
  assert.ok(spec.peer.args.includes(`${GUEST}/guest:/run/bench-pair:ro`))
})

test('no container mounts a document reader or receives protected hosts', async () => {
  const spec = await toolTurn('codex')
  for (const args of [spec.worker.args, spec.peer.args, spec.egress.args]) {
    assert.ok(!args.join(' ').includes('/run/web'))
    assert.ok(!args.join(' ').includes('INTAKE_VM_PROTECTED_HOSTS'))
  }
})

test('every container of a launch has the run in its name and runs the given image', async () => {
  const { containerNames, plainTurn } = await import(SPECS)
  const spec = await toolTurn('claude')
  const names = containerNames(RUN, 'tools')
  for (const [key, args] of Object.entries({
    worker: spec.worker.args,
    egress: spec.egress.args,
    peer: spec.peer.args,
  })) {
    assert.equal(args[args.indexOf('--name') + 1], names[key])
    assert.equal(spec[key].name, names[key])
    assert.ok(args.includes('runner:test'))
  }
  assert.equal(spec.attach, names.peer)
  const plain = plainTurn({ runId: RUN, route: 'none', guestDir: GUEST, image: 'runner:test' })
  assert.equal(plain.attach, `bench-turn-${RUN}`)
  assert.deepEqual(bindSources(plain.create), [`${GUEST}/guest`, `${GUEST}/sessions`])
})

test('each container is recorded under its role and starts its bundle, as the launch check requires', async () => {
  const { plainTurn } = await import(SPECS)
  const { launchProblems } = require('../deployment/tests/dispatch/check-launches.cjs')
  const NODE = ['node', '--no-experimental-strip-types', '--enable-source-maps']
  for (const route of ['claude', 'codex']) {
    const spec = await toolTurn(route)
    assert.deepEqual(spec.worker.args.slice(-4), [...NODE, 'dist/guest/tool-worker.mjs'])
    assert.deepEqual(spec.peer.args.slice(-4), [...NODE, 'dist/guest/guest-main.mjs'])
    assert.deepEqual(spec.egress.args.slice(-2), ['python3', '/opt/guest-tools/guest-egress.py'])
    const records = [spec.egress, spec.worker, spec.peer].map(
      ({ role, name, args }) =>
        JSON.stringify({
          event: 'guest_launch',
          run_id: RUN,
          role,
          name,
          image: 'runner:test',
          args,
        }) + '\n',
    )
    const started = [spec.egress.name, spec.worker.name, spec.peer.name, 'end'].join('\n') + '\n'
    assert.deepEqual(launchProblems(records.join(''), started, 'end'), [])
  }
  const plain = plainTurn({ runId: RUN, route: 'claude', guestDir: GUEST, image: 'runner:test' })
  const record = { event: 'guest_launch', run_id: RUN, role: plain.role, name: plain.name }
  const log = JSON.stringify({ ...record, image: 'runner:test', args: plain.create }) + '\n'
  assert.deepEqual(launchProblems(log, `${plain.name}\nend\n`, 'end'), [])
})

test("each wait above the keeper's drain outlasts it: installer, then host", async () => {
  const { readFile } = require('node:fs/promises')
  const { DRAIN_REMOVAL_MS } = await import(resolve(__dirname, '../deployment/keeper/keeper.mjs'))
  const install = await readFile(resolve(__dirname, '../deployment/keeper/install.sh'), 'utf8')
  const [, installer, wait] = install.match(/timeout (\d+) bench-turn drain (\d+)/)
  const drain = Number(wait) + DRAIN_REMOVAL_MS
  assert.ok(Number(installer) * 1000 > drain, `installer ${installer} s, drain ${drain} ms`)
  const host = await readFile(resolve(__dirname, '../dev/vm-keeper.cjs'), 'utf8')
  const [, minutes] = host.match(/const INSTALL_TIMEOUT_MS = (\d+) \* 60_000/)
  // The whole install runs under the host's timeout, with the keeper's start and Docker's restart.
  assert.ok(Number(minutes) * 60_000 > Number(installer) * 1000 + 2 * 150_000)
})

const VERSION = '0123456789abcdef0123456789abcdef'

async function plainTurn(route, versionId) {
  const { plainTurn } = await import(SPECS)
  return plainTurn({
    runId: RUN,
    route,
    guestDir: GUEST,
    image: 'runner:test',
    versionId,
    turnDir: TURN,
  })
}

async function toolTurnWith(route, versionId) {
  const { toolTurn } = await import(SPECS)
  return toolTurn({
    runId: RUN,
    route,
    guestDir: GUEST,
    image: 'runner:test',
    delivery: 'file',
    turnDir: TURN,
    versionId,
  })
}

/** The `--mount` and `--volume` targets of a container, by destination. */
function mountsByTarget(args) {
  const mounts = {}
  args.forEach((flag, index) => {
    const value = args[index + 1] ?? ''
    if (flag === '--mount') {
      const fields = Object.fromEntries(value.split(',').map((field) => field.split('=')))
      mounts[fields.dst] = { src: fields.src, readonly: 'readonly' in fields }
    } else if (flag === '--volume') {
      const [src, dst, mode] = value.split(':')
      mounts[dst] = { src, readonly: mode === 'ro' }
    }
  })
  return mounts
}

/** The credential container of a launch: the plain turn, or the tool worker. */
async function credentialContainers(route, versionId) {
  return [
    (await plainTurn(route, versionId)).create,
    (await toolTurnWith(route, versionId)).worker.args,
  ]
}

test('a Claude turn mounts exactly its token version, read-only, and no store or versions directory', async () => {
  for (const args of await credentialContainers('claude', VERSION)) {
    const mounts = mountsByTarget(args)
    assert.deepEqual(mounts['/run/claude-token'], {
      src: `${GUEST}/claude-versions/token/${VERSION}`,
      readonly: true,
    })
    const sources = bindSources(args)
    assert.ok(!sources.some((source) => exposes(source, `${GUEST}/claude-store`)))
    assert.ok(!sources.some((source) => source === `${GUEST}/claude-versions`))
    assert.ok(!sources.some((source) => source === `${GUEST}/claude-versions/token`))
  }
})

test('a Codex turn mounts its sign-in version at the fixed home, read-write, with the thread store over its thread paths', async () => {
  const threads = `${GUEST}/codex-threads/subscription`
  for (const args of await credentialContainers('codex', VERSION)) {
    const mounts = mountsByTarget(args)
    assert.deepEqual(mounts['/run/codex-state/account'], {
      src: `${GUEST}/codex-versions/signin/${VERSION}`,
      readonly: false,
    })
    assert.deepEqual(mounts['/run/codex-threads'], { src: threads, readonly: false })
    for (const path of ['sessions', 'archived_sessions', 'thread-writer-locks']) {
      assert.deepEqual(mounts[`/run/codex-state/account/${path}`], {
        src: `${threads}/${path}`,
        readonly: false,
      })
    }
    const sources = bindSources(args)
    assert.ok(!sources.some((source) => exposes(source, `${GUEST}/codex-state`)))
    assert.ok(!sources.some((source) => source === `${GUEST}/codex-versions/signin`))
  }
})

test('a turn with no version mounts no credential', async () => {
  for (const route of ['claude', 'codex']) {
    for (const args of await credentialContainers(route, null)) {
      const sources = bindSources(args)
      for (const store of ['claude-store', 'claude-versions', 'codex-state', 'codex-versions']) {
        assert.ok(
          !sources.some((source) => exposes(source, `${GUEST}/${store}`)),
          `${route} ${store}`,
        )
      }
    }
  }
})

test('a tool peer and egress sidecar mount no credential of their route', async () => {
  for (const route of ['claude', 'codex']) {
    const spec = await toolTurnWith(route, VERSION)
    for (const args of [spec.peer.args, spec.egress.args]) {
      const sources = bindSources(args)
      assert.ok(!sources.some((source) => source.includes('-versions/')), route)
    }
  }
})

const RECORDS = '/var/lib/bench-turn-keeper/runs'

/** A launch of either kind with a lane's binding, as the keeper builds it. */
async function boundLaunch(kind, binding) {
  const specs = await import(SPECS)
  const common = {
    runId: RUN,
    route: 'claude',
    guestDir: GUEST,
    image: 'runner:test',
    removalRecords: RECORDS,
    ...binding,
  }
  if (kind === 'plain') {
    const spec = specs.plainTurn(common)
    return { guest: spec.create, others: [] }
  }
  const spec = specs.toolTurn({ ...common, delivery: 'file', turnDir: TURN })
  return { guest: spec.peer.args, others: [spec.worker.args, spec.egress.args] }
}

/** The `-e`/`--env` values a container's arguments set, by name. */
function environmentOf(args) {
  const values = {}
  args.forEach((flag, index) => {
    if (flag === '-e' || flag === '--env') {
      const [name, ...rest] = args[index + 1].split('=')
      values[name] = rest.join('=')
    }
  })
  return values
}

test('the paired guest is told its run, its start line and the version it mounted', async () => {
  for (const kind of ['plain', 'tools']) {
    for (const [binding, version, missing] of [
      [{ selector: 'default', versionId: VERSION, credentialMissing: false }, VERSION, '0'],
      [{ selector: VERSION, versionId: null, credentialMissing: true }, 'none', '1'],
      [{ selector: 'probe', versionId: null, credentialMissing: false }, 'none', '0'],
    ]) {
      const { guest } = await boundLaunch(kind, binding)
      const environment = environmentOf(guest)
      assert.deepEqual(
        [
          environment.INTAKE_VM_RUN_ID,
          environment.INTAKE_VM_LANE_SELECTOR,
          environment.INTAKE_VM_CREDENTIAL_VERSION,
          environment.INTAKE_VM_CREDENTIAL_MISSING,
        ],
        [RUN, binding.selector, version, missing],
        `${kind} ${binding.selector}`,
      )
    }
  }
})

test("only a probe's paired guest binds the keeper's removal records, read-only", async () => {
  for (const kind of ['plain', 'tools']) {
    const probe = await boundLaunch(kind, { selector: 'probe', versionId: null })
    assert.deepEqual(mountsByTarget(probe.guest)['/run/keeper-runs'], {
      src: RECORDS,
      readonly: true,
    })
    for (const args of probe.others) {
      assert.ok(!bindSources(args).some((source) => exposes(source, RECORDS)), kind)
    }
    const turn = await boundLaunch(kind, { selector: 'default', versionId: VERSION })
    for (const args of [turn.guest, ...turn.others]) {
      assert.ok(!bindSources(args).some((source) => exposes(source, RECORDS)), kind)
    }
  }
})

test('only the provider container mounts the named API key across rotations', async () => {
  for (const provider of ['claude', 'codex']) {
    const route = provider + '-key'
    for (const version of [VERSION, 'a'.repeat(32)]) {
      for (const args of await credentialContainers(route, version)) {
        const mounts = mountsByTarget(args)
        const src = GUEST + '/' + provider + '-versions/key/' + version
        assert.deepEqual(mounts['/run/api-key'], { src, readonly: true })
        assert.deepEqual(
          bindSources(args).filter((s) => s.includes('-versions')),
          [src],
        )
        if (provider === 'codex') {
          assert.deepEqual(mounts['/run/codex-api'], {
            src: GUEST + '/codex-threads/api_key',
            readonly: false,
          })
        }
      }
      const tool = await toolTurnWith(route, version)
      const plain = await plainTurn(route, version)
      for (const args of [tool.peer.args, tool.egress.args, plain.egress.args]) {
        assert.ok(!bindSources(args).some((s) => s.includes('-versions')))
      }
    }
    for (const args of [
      ...(await credentialContainers(provider, VERSION)),
      ...(await credentialContainers(route, null)),
    ]) {
      assert.ok(!bindSources(args).some((s) => s.includes('/key/')))
    }
  }
})

test('retained key output stays with the provider and role across rotation', async () => {
  for (const route of ['claude-key', 'codex-key']) {
    const providers = await credentialContainers(route, VERSION)
    const rotated = await credentialContainers(route, 'a'.repeat(32))
    const excluded = [(await plainTurn('none', null)).create]
    for (const other of ['claude', 'codex', 'claude-key', 'codex-key']) {
      const tool = await toolTurnWith(other, VERSION)
      excluded.push(tool.peer.args, tool.egress.args)
      if (other !== route) excluded.push(...(await credentialContainers(other, VERSION)))
    }
    for (const [index, args] of providers.entries()) {
      const retained = mountsByTarget(args)['/home/node/sessions'].src
      assert.equal(mountsByTarget(rotated[index])['/home/node/sessions'].src, retained)
      // Include parents and children of the writable tree, not just identical binds.
      for (const other of [...excluded, providers[1 - index]]) {
        assert.ok(!bindSources(other).some((source) => exposes(source, retained)), retained)
      }
    }
  }
})

test('the worker and supervisor receive the identity of the mounted version and run', async () => {
  for (const route of ['claude', 'codex', 'claude-key', 'codex-key']) {
    const spec = await toolTurnWith(route, VERSION)
    for (const container of [spec.worker, spec.peer]) {
      for (const entry of [
        'INTAKE_VM_RUN_ID=' + RUN,
        'INTAKE_VM_LANE_SELECTOR=default',
        'INTAKE_VM_CREDENTIAL_VERSION=' + VERSION,
        'INTAKE_VM_CREDENTIAL_MISSING=0',
      ])
        assert.ok(container.args.includes(entry), route + ' ' + container.name + ' ' + entry)
    }
  }
})
