const test = require('node:test')
const assert = require('node:assert/strict')
const { resolve, posix } = require('node:path')

const SPECS = resolve(__dirname, '../deployment/keeper/container-specs.mjs')
const RUN = '0f8fad5b-d9cb-469f-a165-70867728950e'
const GUEST = '/home/lima/bench-intake-guest'
const TURN = `/run/bench-turn-keeper/turns/${RUN}`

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
    assert.ok(spec.worker.includes('INTAKE_VM_EVIDENCE_DELIVERY=file'))
    assert.ok(!spec.peer.join(' ').includes('INTAKE_VM_EVIDENCE_DELIVERY'))
    assert.ok(!spec.egress.join(' ').includes('INTAKE_VM_EVIDENCE_DELIVERY'))
  }
})

test('the policy is writable by the supervisor, readable by egress only, and never exposed to the worker', async () => {
  for (const route of ['claude', 'codex']) {
    const spec = await toolTurn(route)
    const policy = `${TURN}/policy`
    assert.ok(spec.peer.includes(`${policy}:/run/policy`))
    assert.ok(spec.egress.includes(`${policy}:/run/policy:ro`))
    const sources = bindSources(spec.worker)
    assert.ok(sources.length > 0)
    for (const source of sources) {
      assert.ok(!exposes(source, policy), `worker binds ${source}`)
    }
    assert.ok(!spec.worker.join(' ').includes('/run/policy'))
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
  for (const [name, args] of Object.entries({ worker: spec.worker, egress: spec.egress })) {
    const sources = bindSources(args)
    assert.ok(!sources.some((source) => exposes(source, `${TURN}/reap`)), name)
    assert.ok(!sources.some((source) => exposes(source, `${GUEST}/guest`)), name)
  }
  assert.ok(spec.peer.includes(`${TURN}/reap:/run/reap`))
  assert.ok(spec.peer.includes(`${GUEST}/guest:/run/bench-pair:ro`))
})

test('no container mounts a document reader or receives protected hosts', async () => {
  const spec = await toolTurn('codex')
  for (const args of [spec.worker, spec.peer, spec.egress]) {
    assert.ok(!args.join(' ').includes('/run/web'))
    assert.ok(!args.join(' ').includes('INTAKE_VM_PROTECTED_HOSTS'))
  }
})

test('every container of a launch has the run in its name and runs the given image', async () => {
  const { containerNames, plainTurn } = await import(SPECS)
  const spec = await toolTurn('claude')
  const names = containerNames(RUN, 'tools')
  for (const [key, args] of Object.entries({
    worker: spec.worker,
    egress: spec.egress,
    peer: spec.peer,
  })) {
    assert.equal(args[args.indexOf('--name') + 1], names[key])
    assert.ok(args.includes('runner:test'))
  }
  assert.equal(spec.attach, names.peer)
  const plain = plainTurn({ runId: RUN, route: 'none', guestDir: GUEST, image: 'runner:test' })
  assert.equal(plain.attach, `bench-turn-${RUN}`)
  assert.deepEqual(bindSources(plain.create), [`${GUEST}/guest`, `${GUEST}/sessions`])
})
