const test = require('node:test')
const assert = require('node:assert/strict')
const { spawn, spawnSync } = require('node:child_process')
const { once } = require('node:events')
const { chmod, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises')
const { createServer } = require('node:net')
const { createRequire } = require('node:module')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

const RELAY = resolve(__dirname, '../deployment/bridge/relay.mjs')
const MARKER = 'bench-turn-claimed'
const OFFER = 'bench-lane/2 claude subscription tools\n'
/** A credential version's ID, as the guest's versions store makes it. */
const VERSION = '0123456789abcdef0123456789abcdef'
const REPOSITORY = resolve(__dirname, '../..')
// The intake server's compiler parses these sources, so comments cannot change what is read.
const ts = createRequire(join(REPOSITORY, 'intake-server/package.json'))('typescript')

/** The initializer of the top-level `const name` declared in a repository file. */
async function declaredConstant(path, name) {
  const text = await readFile(join(REPOSITORY, path), 'utf8')
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) {
      continue
    }
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.name.text === name) {
        return declaration.initializer
      }
    }
  }
  assert.fail(`${path} declares ${name}`)
}

function numberValue(node) {
  assert.ok(node && ts.isNumericLiteral(node), `a number literal, not ${node?.getText()}`)
  return Number(node.text)
}

// Stands in for Lima. A turn launch through the keeper's client runs FAKE_LANE; asking the keeper to
// stop a run succeeds; the status and catalogue pumps run FAKE_PUMP with their container and
// socket, or fail without one, which the relay retries apart from its turns. Each guest command is
// logged to FAKE_LIMACTL_LOG, when set, before it runs, and its exact arguments to
// FAKE_LIMACTL_ARGS as one JSON array a line.
const FAKE_LIMACTL = `#!/bin/sh
shift 3
[ "$1" = sudo ] && shift
if [ -n "$FAKE_LIMACTL_LOG" ]; then printf '%s %s %s %s\\n' "$1" "$2" "$3" "$4" >> "$FAKE_LIMACTL_LOG"; fi
if [ -n "$FAKE_LIMACTL_ARGS" ]; then node -e 'console.log(JSON.stringify(process.argv.slice(1)))' "$@" >> "$FAKE_LIMACTL_ARGS"; fi
case "$1" in
  bench-turn) case "$2" in launch) exec node -e "$FAKE_LANE" ;; stop) exit 0 ;; esac; exit 2 ;;
  docker) if [ -n "$FAKE_PUMP" ]; then exec node -e "$FAKE_PUMP" "$4" "$8"; fi; exit 1 ;;
esac
exit 2
`

// A guest: "claim" from the coordinator makes it report its claim (unless FAKE_NO_MARKER), "exit"
// ends it, and so does the end of its input.
const FAKE_LANE = `
process.stderr.write('guest says hello\\n')
let text = ''
let claimed = false
process.stdin.on('data', (bytes) => {
  text += bytes
  if (!claimed && text.includes('claim\\n')) {
    claimed = true
    if (!process.env.FAKE_NO_MARKER) process.stderr.write('${MARKER}\\n')
  }
  if (text.includes('long\\n') && !claimed) {
    claimed = true
    // An overlong unfinished line, then the marker text finishing that same line.
    process.stderr.write('x'.repeat(5000))
    setTimeout(() => process.stderr.write('${MARKER}\\n'), 200)
  }
  if (text.includes('record\\n') && !claimed) {
    claimed = true
    // A claim, then a long launch record written in two parts, with a pause between.
    process.stderr.write('${MARKER}\\n')
    const record = JSON.stringify({ event: 'guest_launch', run_id: 'long', role: 'worker', args: ['x'.repeat(6000)] })
    process.stderr.write(record.slice(0, 5000))
    setTimeout(() => process.stderr.write(record.slice(5000) + '\\n'), 1000)
  }
  if (text.includes('logrec\\n') && !claimed) {
    claimed = true
    // A claim, then a long log record written in two parts, with a pause between.
    process.stderr.write('${MARKER}\\n')
    const record = JSON.stringify({ time: 't', level: 'error', role: 'vm-guest', event: 'guest_turn_refused', error: { stack: 'z'.repeat(6000) } })
    process.stderr.write(record.slice(0, 5000))
    setTimeout(() => process.stderr.write(record.slice(5000) + '\\n'), 1000)
  }
  if (text.includes('diag\\n') && !claimed) {
    claimed = true
    // A claim, then an overlong diagnostic finished a second later.
    process.stderr.write('${MARKER}\\n' + 'y'.repeat(5000))
    setTimeout(() => process.stderr.write('tail\\n'), 1000)
  }
  if (text.includes('exit\\n')) process.exit(0)
})
process.stdin.on('end', () => process.exit(0))
`

// Stands in for the host's Docker, which reaches a containerized coordinator: FAKE_DOCKER_PUMP
// runs in place of the relay's own pump, which it gets with its port as arguments.
const FAKE_DOCKER = `#!/bin/sh
exec node -e "$FAKE_DOCKER_PUMP" "$6" "$7"
`

const teardowns = new WeakMap()

/**
 * Adds a teardown step to the case. Steps run last-added first, and all of them run even when one
 * fails, so a relay is gone before the directories it writes to and the coordinator it answers.
 */
function afterCase(t, step) {
  if (!teardowns.has(t)) {
    const steps = []
    teardowns.set(t, steps)
    t.after(async () => {
      const failures = []
      for (const next of steps.reverse()) {
        try {
          await next()
        } catch (error) {
          failures.push(error)
        }
      }
      if (failures.length > 0) {
        throw new AggregateError(failures, 'teardown failed')
      }
    })
  }
  teardowns.get(t).push(step)
}

/** How long a killed relay's process group gets to disappear. */
const REAP_MS = 10_000

/** Whether `signal` reached the process group the child leads. */
function signalGroup(child, signal) {
  try {
    process.kill(-child.pid, signal)
    return true
  } catch {
    return false
  }
}

/** Kills the relay with every guest command it started, and waits until none is left. */
async function reap(child) {
  signalGroup(child, 'SIGKILL')
  await until(() => !signalGroup(child, 0), 'relay process group gone', REAP_MS)
}

/**
 * A coordinator stand-in that records every connection the relay opens; with `autoStart` it asks
 * for each offer's guest at once.
 */
async function coordinator(t, { autoStart = false, offer = OFFER } = {}) {
  const sockets = []
  const received = new Map()
  const server = createServer((socket) => {
    socket.on('error', () => socket.destroy())
    received.set(socket, '')
    socket.on('data', (bytes) => {
      received.set(socket, received.get(socket) + bytes)
      if (autoStart && received.get(socket) === offer) {
        socket.write(`go ${autoStart === true ? 'default' : autoStart}\n`)
      }
    })
    sockets.push(socket)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  afterCase(t, () => {
    for (const socket of sockets) {
      socket.destroy()
    }
    server.close()
  })
  const open = () => sockets.filter((socket) => !socket.destroyed)
  /** Waits for the socket's offer, then asks for its guest and sends it `text`. */
  const start = async (socket, text, selector = 'default') => {
    await until(() => received.get(socket) === offer, 'lane offer')
    socket.write(`go ${selector}\n` + (text ?? ''))
  }
  return {
    port: server.address().port,
    sockets,
    open,
    received: (socket) => received.get(socket),
    start,
  }
}

async function relay(t, port, env = {}, { container } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'relay-turns-'))
  afterCase(t, () => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'limactl'), FAKE_LIMACTL)
  await chmod(join(root, 'limactl'), 0o755)
  await writeFile(join(root, 'docker'), FAKE_DOCKER)
  await chmod(join(root, 'docker'), 0o755)
  const child = spawn(
    process.execPath,
    [
      RELAY,
      'bench-agent-test',
      String(port),
      '/guest',
      'runner:test',
      ...(container ? [container] : []),
    ],
    {
      detached: true,
      stdio: ['ignore', 'ignore', 'pipe'],
      env: {
        PATH: env.PATH ?? root + ':' + process.env.PATH,
        INTAKE_VM_CLAUDE_SUBSCRIPTION: '1',
        FAKE_LANE,
        ...env,
      },
    },
  )
  let stderr = ''
  child.stderr.on('data', (bytes) => {
    stderr += bytes
  })
  const exited = once(child, 'exit')
  afterCase(t, () => reap(child))
  return { child, exited, stderr: () => stderr }
}

async function until(condition, label, boundMs = 10_000) {
  const deadline = Date.now() + boundMs
  while (!(await condition())) {
    if (Date.now() > deadline) {
      assert.fail(label)
    }
    await delay(25)
  }
}

test('a failed teardown step keeps no other step from running, last added first', async () => {
  const hooks = []
  const ran = []
  const fakeCase = { after: (hook) => hooks.push(hook) }
  afterCase(fakeCase, () => ran.push('coordinator'))
  afterCase(fakeCase, () => assert.fail('directory not empty'))
  afterCase(fakeCase, () => ran.push('relay'))
  assert.equal(hooks.length, 1)
  await assert.rejects(hooks[0](), AggregateError)
  assert.deepEqual(ran, ['relay', 'coordinator'])
})

test('an idle relay offers one lane and starts no guest', async (t) => {
  const server = await coordinator(t)
  const relayed = await relay(t, server.port)
  await until(() => server.open().length === 1, 'first connection')
  await until(() => server.received(server.open()[0]) === OFFER, 'lane offer')
  await delay(1500)
  assert.equal(server.open().length, 1)
  assert.ok(!relayed.stderr().includes('guest says hello'), relayed.stderr())
})

test('a started lane makes the relay offer the next, up to its capacity', async (t) => {
  const server = await coordinator(t)
  await relay(t, server.port, { INTAKE_VM_RELAY_TURNS: '3' })
  for (let lanes = 1; lanes <= 3; lanes++) {
    await until(() => server.open().length === lanes, `connection ${lanes}`)
    await server.start(server.open().at(-1), 'claim\n')
  }
  // Three busy turns: no fourth connection.
  await delay(1500)
  assert.equal(server.open().length, 3)
  // A busy turn that ends frees room for an offer.
  server.open()[0].write('exit\n')
  await until(
    () => server.sockets.length === 4 && server.open().length === 3,
    'replacement after a turn ends',
  )
})

test('a guest that reports no claim still lets the next lane be offered', async (t) => {
  const server = await coordinator(t)
  await relay(t, server.port, { FAKE_NO_MARKER: '1' })
  await until(() => server.open().length === 1, 'first connection')
  await server.start(server.open()[0], 'claim\n')
  await until(() => server.open().length === 2, 'next offer')
})

test('an offer answered with anything but go is dropped and replaced', async (t) => {
  const server = await coordinator(t)
  const relayed = await relay(t, server.port)
  await until(() => server.open().length === 1, 'first connection')
  await until(() => server.received(server.open()[0]) === OFFER, 'lane offer')
  server.open()[0].write('nope\n')
  await until(() => server.sockets.length === 2 && server.open().length === 1, 'replacement')
  assert.ok(!relayed.stderr().includes('guest says hello'), relayed.stderr())
})

test('a ready connection the coordinator drops is replaced', async (t) => {
  const server = await coordinator(t)
  await relay(t, server.port)
  await until(() => server.open().length === 1, 'first connection')
  server.open()[0].destroy()
  await until(() => server.open().length === 1 && server.sockets.length === 2, 'replacement')
})

test('a guest launcher that cannot start is retried at a bounded pace', async (t) => {
  const server = await coordinator(t, { autoStart: true })
  // No limactl on the path, so every guest fails to spawn; one lane, asked at once each time.
  await relay(t, server.port, { PATH: '/nonexistent', INTAKE_VM_RELAY_TURNS: '1' })
  await delay(2000)
  // One connection per lane attempt, each followed by the 500 ms wait.
  assert.ok(server.sockets.length >= 1 && server.sockets.length <= 5, String(server.sockets.length))
})

test('the relay forwards guest messages and keeps claim reports to itself', async (t) => {
  const server = await coordinator(t)
  const relayed = await relay(t, server.port)
  await until(() => server.open().length === 1, 'first connection')
  await server.start(server.open()[0], 'claim\n')
  await until(() => server.open().length === 2, 'second connection')
  await until(() => relayed.stderr().includes('guest says hello'), 'forwarded line')
  assert.ok(!relayed.stderr().includes(MARKER), relayed.stderr())
  // The launch names its run and the lane's local port, which the coordinator sees as its peer.
  const launch = relayed
    .stderr()
    .split('\n')
    .map((line) => (line.startsWith('{') ? JSON.parse(line) : {}))
    .find((entry) => entry.event === 'guest_launch')
  assert.match(launch.run_id, /^[0-9a-f-]{36}$/)
  assert.equal(launch.lane_port, server.sockets[0].remotePort)
  // The turn keeper's launch client records each container it was given.
  assert.equal(launch.role, 'dispatch')
  assert.equal(launch.args, undefined)
  assert.equal(launch.image, undefined)
})

/** The `guest_launch` records in a relay's standard error. */
function launches(stderr) {
  return stderr
    .split('\n')
    .map((line) => (line.startsWith('{') ? JSON.parse(line) : {}))
    .filter((entry) => entry.event === 'guest_launch')
}

test('a launch is dispatched to the turn keeper under the run it records', async (t) => {
  const server = await coordinator(t, { autoStart: true })
  const root = await mkdtemp(join(tmpdir(), 'relay-args-'))
  afterCase(t, () => rm(root, { recursive: true, force: true }))
  const argsLog = join(root, 'args.jsonl')
  const relayed = await relay(t, server.port, {
    INTAKE_VM_RELAY_TURNS: '1',
    FAKE_LIMACTL_ARGS: argsLog,
  })
  await until(() => launches(relayed.stderr()).length > 0, 'launch record')
  const [launch] = launches(relayed.stderr())
  assert.equal(launch.role, 'dispatch')
  assert.equal(launch.lane_port, server.sockets[0].remotePort)
  const deadline = Date.now() + 10_000
  let calls = []
  while (calls.length === 0) {
    assert.ok(Date.now() < deadline, 'guest args')
    await delay(25)
    const text = await readFile(argsLog, 'utf8').catch(() => '')
    calls = text
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .filter((call) => call[0] === 'bench-turn' && call[1] === 'launch')
  }
  assert.deepEqual(calls[0].slice(2, 5), [launch.run_id, 'claude', 'tools'])
  // The image, then the start line's selector, which the keeper resolves.
  assert.deepEqual(calls[0].slice(-2), ['runner:test', 'default'])
})

/** The `bench-turn launch` calls the fake Lima logged, each as its exact arguments. */
async function launchCalls(argsLog) {
  const text = await readFile(argsLog, 'utf8').catch(() => '')
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((call) => call[0] === 'bench-turn' && call[1] === 'launch')
}

async function argsRelay(t, server, env = {}) {
  const root = await mkdtemp(join(tmpdir(), 'relay-args-'))
  afterCase(t, () => rm(root, { recursive: true, force: true }))
  const argsLog = join(root, 'args.jsonl')
  const relayed = await relay(t, server.port, { FAKE_LIMACTL_ARGS: argsLog, ...env })
  return { relayed, calls: () => launchCalls(argsLog) }
}

test('a lane offers its provider, sign-in method and `tools` under bench-lane/2', async (t) => {
  for (const [env, offer] of [
    [{}, 'bench-lane/2 claude subscription tools\n'],
    [
      { INTAKE_VM_CLAUDE_SUBSCRIPTION: '', INTAKE_VM_CODEX_SUBSCRIPTION: '1' },
      'bench-lane/2 codex subscription tools\n',
    ],
  ]) {
    const server = await coordinator(t, { offer })
    await relay(t, server.port, { INTAKE_VM_STATUS_FORWARDING: '0', ...env })
    await until(() => server.open().length === 1, 'first connection')
    await until(() => server.received(server.open()[0]) === offer, offer)
  }
})

test('a relay with no provider route refuses to start and offers no lane', async (t) => {
  const server = await coordinator(t)
  const relayed = await relay(t, server.port, { INTAKE_VM_CLAUDE_SUBSCRIPTION: '' })
  // `close` comes after the last of its output, which `exit` may precede.
  const [code] = await once(relayed.child, 'close', { signal: AbortSignal.timeout(10_000) })
  assert.notEqual(code, 0)
  assert.match(relayed.stderr(), /one provider route/)
  assert.equal(server.sockets.length, 0)
})

test('API key offers reach the keeper with the method and version intact', async (t) => {
  for (const provider of ['claude', 'codex']) {
    const offer = 'bench-lane/2 ' + provider + ' api_key tools\n'
    const server = await coordinator(t, { offer })
    const { calls } = await argsRelay(t, server, {
      INTAKE_VM_CLAUDE_SUBSCRIPTION: '',
      INTAKE_VM_API_KEY_PROVIDER: provider,
    })
    await until(
      () => server.open().length === 1 && server.received(server.open()[0]) === offer,
      offer,
    )
    await server.start(server.open()[0], 'claim\n', VERSION)
    await until(async () => (await calls()).length === 1, 'launch')
    const [call] = await calls()
    assert.deepEqual(call.slice(3, 5), [provider + '-key', 'tools'])
    assert.equal(call.at(-1), VERSION)
  }
})

test("each start line's selector reaches the turn keeper's launch", async (t) => {
  const server = await coordinator(t)
  const { calls } = await argsRelay(t, server, { INTAKE_VM_RELAY_TURNS: '3' })
  const selectors = ['default', VERSION, 'probe']
  for (const [index, selector] of selectors.entries()) {
    await until(() => server.open().length === index + 1, `connection ${index + 1}`)
    await server.start(server.open().at(-1), 'claim\n', selector)
    await until(async () => (await calls()).length > index, `launch ${index + 1}`)
  }
  assert.deepEqual(
    (await calls()).map((call) => call.at(-1)),
    selectors,
  )
})

test('a split start line selects the version and hands the following bytes to the guest', async (t) => {
  const server = await coordinator(t)
  const { calls } = await argsRelay(t, server, {
    INTAKE_VM_RELAY_TURNS: '1',
    FAKE_LANE: 'process.stdin.pipe(process.stdout)',
  })
  await until(() => server.open().length === 1, 'first connection')
  const socket = server.open()[0]
  await until(() => server.received(socket) === OFFER, 'lane offer')
  const payload = Buffer.from([0x16, 0x03, 0x01, 0x00, 0xff])
  let echo = Buffer.alloc(0)
  socket.on('data', (chunk) => {
    echo = Buffer.concat([echo, chunk])
  })
  socket.write('go 0123456789abcdef')
  await delay(300)
  socket.write(Buffer.concat([Buffer.from('0123456789abcdef\n'), payload]))
  await until(() => echo.length >= payload.length, 'guest echo')
  assert.deepEqual(echo, payload)
  const launches = await calls()
  assert.equal(launches.length, 1)
  assert.equal(launches[0].at(-1), VERSION)
})

test('a start line with an unknown selector, or none, starts no guest', async (t) => {
  for (const line of [
    'go\n',
    'go claude\n',
    `go ${VERSION}0\n`,
    'go  default\n',
    `go ${'0'.repeat(80)}\n`,
  ]) {
    const server = await coordinator(t)
    const { relayed, calls } = await argsRelay(t, server, { INTAKE_VM_RELAY_TURNS: '1' })
    await until(() => server.open().length === 1, 'first connection')
    await until(() => server.received(server.open()[0]) === OFFER, 'lane offer')
    server.open()[0].write(line)
    await until(() => server.sockets.length === 2 && server.open().length === 1, `${line} replaced`)
    assert.deepEqual(await calls(), [], line)
    assert.ok(!relayed.stderr().includes('guest says hello'), relayed.stderr())
  }
})

test('the marker text ending an overlong line is forwarded, not taken as a claim', async (t) => {
  const server = await coordinator(t)
  const relayed = await relay(t, server.port)
  await until(() => server.open().length === 1, 'first connection')
  await server.start(server.open()[0], 'long\n')
  await until(() => relayed.stderr().includes(MARKER), 'forwarded marker text')
  // The marker is not taken out of the forwarded text.
  await delay(500)
  assert.ok(relayed.stderr().includes('x'.repeat(100) + '\n' + MARKER + '\n'), 'forwarded lines')
})

test("a long launch record is forwarded whole while another lane's launch is logged", async (t) => {
  const server = await coordinator(t)
  const relayed = await relay(t, server.port, { INTAKE_VM_RELAY_TURNS: '2' })
  await until(() => server.open().length === 1, 'first connection')
  await server.start(server.open()[0], 'record\n')
  // The claim opens the next lane, whose launch the relay logs while the record is half written.
  await until(() => server.open().length === 2, 'second connection')
  await server.start(server.open()[1])
  await until(
    () => launches(relayed.stderr()).some((entry) => entry.run_id === 'long'),
    'long record',
  )
  const runs = launches(relayed.stderr()).map((entry) => entry.run_id)
  assert.equal(runs.length, 3, relayed.stderr().slice(0, 300))
  assert.equal(runs[2], 'long')
})

test("a guest's long log record is forwarded whole while another lane's launch is logged", async (t) => {
  const server = await coordinator(t)
  const relayed = await relay(t, server.port, { INTAKE_VM_RELAY_TURNS: '2' })
  await until(() => server.open().length === 1, 'first connection')
  await server.start(server.open()[0], 'logrec\n')
  await until(() => server.open().length === 2, 'second connection')
  await server.start(server.open()[1])
  await until(() => relayed.stderr().includes('"guest_turn_refused"'), 'long record')
  const record = relayed
    .stderr()
    .split('\n')
    .find((line) => line.includes('"guest_turn_refused"'))
  assert.equal(JSON.parse(record).error.stack, 'z'.repeat(6000))
})

test("another lane's launch logged during an overlong diagnostic starts its own line", async (t) => {
  const server = await coordinator(t)
  const relayed = await relay(t, server.port, { INTAKE_VM_RELAY_TURNS: '2' })
  await until(() => server.open().length === 1, 'first connection')
  await server.start(server.open()[0], 'diag\n')
  await until(() => server.open().length === 2, 'second connection')
  // The next lane starts once the diagnostic's first part has been forwarded.
  await until(() => relayed.stderr().includes('y'.repeat(4097)), 'diagnostic fragment')
  await server.start(server.open()[1])
  await until(() => relayed.stderr().includes('tail\n'), 'diagnostic finished')
  assert.equal(launches(relayed.stderr()).length, 2, relayed.stderr().slice(0, 300))
})

test('SIGTERM closes every connection and the relay exits', async (t) => {
  const server = await coordinator(t)
  const relayed = await relay(t, server.port, { INTAKE_VM_RELAY_TURNS: '2' })
  await until(() => server.open().length === 1, 'first connection')
  await server.start(server.open()[0], 'claim\n')
  await until(() => server.open().length === 2, 'second connection')
  relayed.child.kill('SIGTERM')
  const [code] = await relayed.exited
  assert.equal(code, 0)
  await until(() => server.open().length === 0, 'connections closed')
  assert.equal(server.sockets.length, 2)
})

/** The status pump of a fake guest runs `script`; every other pump exits. */
function statusPump(script) {
  return `if (!process.argv[2].endsWith('status.sock')) process.exit(1);\n${script}`
}

/** A coordinator connection that isn't a lane offer: the status pump's bytes. */
function statusConnection(server, text) {
  return server.sockets.find((socket) => server.received(socket).startsWith(text))
}

test("a status pump is carried when Lima's warning comes before its ready line", async (t) => {
  const server = await coordinator(t)
  const relayed = await relay(t, server.port, {
    FAKE_PUMP: statusPump(`
      process.stderr.write('mux_client_request_session: session request failed: Session open refused by peer\\r\\n')
      setTimeout(() => {
        process.stderr.write('ControlSocket x already exists, disabling multiplexing\\r\\nready\\n')
        process.stdout.write('status bytes')
        process.stdin.pipe(process.stdout)
      }, 200)`),
  })
  await until(() => statusConnection(server, 'status bytes'), 'status connection')
  const socket = statusConnection(server, 'status bytes')
  socket.write(' and back')
  await until(() => server.received(socket) === 'status bytes and back', 'bytes both ways')
  assert.doesNotMatch(relayed.stderr(), /relay_peer_start_failed.*status\.sock/)
})

test('a status pump that keeps failing to start is logged once, with its reason', async (t) => {
  const server = await coordinator(t)
  const commands = await guestCommands(t)
  const relayed = await relay(t, server.port, {
    FAKE_LIMACTL_LOG: commands.log,
    FAKE_PUMP: statusPump(`
      console.error('time=' + Date.now() + ' No such container: bench-claude-management')
      process.exitCode = 1`),
  })
  const attempts = async () =>
    (await commands.read()).match(/bench-claude-management/g)?.length ?? 0
  // The status and command pumps both use this container, so six are three attempts of each.
  await until(async () => (await attempts()) >= 6, 'retries')
  const failures = relayed
    .stderr()
    .split('\n')
    .filter((line) => line.includes('relay_peer_start_failed'))
    .map((line) => JSON.parse(line))
  const status = failures.filter((entry) => entry.socket.endsWith('status.sock'))
  assert.equal(status.length, 1, relayed.stderr())
  assert.equal(status[0].peer, 'bench-claude-management')
  assert.equal(status[0].reason, 'exited')
  assert.equal(status[0].exit, 1)
  assert.match(status[0].detail, /No such container: bench-claude-management$/)
  // Both catalogue pumps share a socket, so their one failure is one record.
  assert.equal(failures.length, 3, relayed.stderr())
})

// What a stop must get past, in a pump and in a guest launcher: a command that ignores its signal,
// and one whose own child, as `ssh` is to `limactl`, holds its output open after it has gone.
const HOLD_OUTPUT = "require('node:child_process').spawn('sleep', ['60'], { stdio: 'inherit' });"
const STUBBORN = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"

for (const [name, script] of Object.entries({
  'ignores its signal': STUBBORN,
  'leaves a process holding its output': HOLD_OUTPUT + 'setInterval(() => {}, 1000);',
})) {
  test(`SIGTERM ends the relay when a connected status pump ${name}`, async (t) => {
    const server = await coordinator(t)
    const relayed = await relay(t, server.port, {
      FAKE_PUMP: statusPump(
        `${script} process.stderr.write('ready\\n'); process.stdout.write('up')`,
      ),
    })
    await until(() => statusConnection(server, 'up'), 'status connection')
    await exitsInTime(relayed)
  })

  test(`SIGTERM ends the relay when a starting status pump ${name}`, async (t) => {
    const server = await coordinator(t)
    const commands = await guestCommands(t)
    const relayed = await relay(t, server.port, {
      FAKE_LIMACTL_LOG: commands.log,
      FAKE_PUMP: statusPump(
        `${script} require('node:fs').appendFileSync(process.env.FAKE_LIMACTL_LOG, 'starting')`,
      ),
    })
    await until(async () => (await commands.read()).includes('starting'), 'pump starting')
    await exitsInTime(relayed)
  })
}

test("a containerized coordinator is reached when a warning comes before its pump's ready line", async (t) => {
  const server = await coordinator(t)
  await relay(
    t,
    server.port,
    {
      INTAKE_VM_STATUS_FORWARDING: '0',
      FAKE_DOCKER_PUMP: `
        process.stderr.write('WARNING: something about the engine\\n')
        setTimeout(() => {
          const pump = process.argv[1]
          process.argv = [process.argv[0], process.argv[2]]
          new Function('require', pump)(require)
        }, 200)`,
    },
    { container: 'coordinator' },
  )
  await until(() => server.open().length === 1, 'first connection')
  await until(() => server.received(server.open()[0]) === OFFER, 'lane offer')
})

test("SIGTERM ends the relay when a containerized coordinator's pump outlives its input", async (t) => {
  const commands = await guestCommands(t)
  const relayed = await relay(
    t,
    1,
    {
      INTAKE_VM_STATUS_FORWARDING: '0',
      FAKE_LIMACTL_LOG: commands.log,
      FAKE_DOCKER_PUMP: `${STUBBORN}
        process.stdin.once('data', () => require('node:fs').appendFileSync(process.env.FAKE_LIMACTL_LOG, 'offered'))
        process.stderr.write('ready\\n')`,
    },
    { container: 'coordinator' },
  )
  await until(async () => (await commands.read()).includes('offered'), 'lane offer')
  await exitsInTime(relayed)
})

test('SIGTERM shortens the wait for a launcher whose connection had already closed', async (t) => {
  const server = await coordinator(t)
  const commands = await guestCommands(t)
  const relayed = await relay(t, server.port, {
    INTAKE_VM_STATUS_FORWARDING: '0',
    FAKE_LIMACTL_LOG: commands.log,
    FAKE_LANE: STUBBORN,
  })
  await until(() => server.open().length === 1, 'first connection')
  await server.start(server.open()[0])
  await until(async () => (await commands.read()).includes('bench-turn launch'), 'launch')
  server.sockets[0].destroy()
  // The relay asks for the run's stop as it sees the connection close.
  await until(async () => (await commands.read()).includes('bench-turn stop'), 'connection closed')
  await exitsInTime(relayed, 30_000)
})

/** Stops the relay and checks it exits, by default well inside a guest launcher's 20 s. */
async function exitsInTime(relayed, boundMs = 12_000) {
  relayed.child.kill('SIGTERM')
  const code = await Promise.race([
    relayed.exited.then(([exitCode]) => exitCode),
    delay(boundMs, 'still running', { ref: false }),
  ])
  assert.equal(code, 0)
}

/** The guest commands the relay ran, one line each, as the fake Lima logged them. */
async function guestCommands(t) {
  const root = await mkdtemp(join(tmpdir(), 'relay-commands-'))
  afterCase(t, () => rm(root, { recursive: true, force: true }))
  const log = join(root, 'limactl.log')
  await writeFile(log, '')
  return { log, read: () => readFile(log, 'utf8') }
}

test('a subscription relay starts its status and catalogue pumps by default', async (t) => {
  const server = await coordinator(t)
  const commands = await guestCommands(t)
  await relay(t, server.port, { FAKE_LIMACTL_LOG: commands.log })
  const pumps = ['docker exec -i bench-claude-management', 'docker exec -i bench-claude-catalog']
  for (const pump of pumps) {
    const deadline = Date.now() + 10_000
    while (!(await commands.read()).includes(pump)) {
      assert.ok(Date.now() < deadline, pump)
      await delay(50)
    }
  }
})

test('with status forwarding off, a relay carries turns and starts nothing in the provider services', async (t) => {
  const server = await coordinator(t)
  const commands = await guestCommands(t)
  await relay(t, server.port, {
    FAKE_LIMACTL_LOG: commands.log,
    INTAKE_VM_STATUS_FORWARDING: '0',
  })
  await until(() => server.open().length === 1, 'first connection')
  await server.start(server.open()[0], 'claim\n')
  await until(() => server.open().length === 2, 'second connection')
  await until(async () => /^bench-turn launch /m.test(await commands.read()), 'the turn ran')
  // Longer than the first status retry, which a forwarding relay makes at once and after 1 s.
  await delay(2500)
  assert.doesNotMatch(await commands.read(), /docker exec/)
})

test('an invalid status forwarding setting stops the relay before it connects', async (t) => {
  const server = await coordinator(t)
  const relayed = await relay(t, server.port, { INTAKE_VM_STATUS_FORWARDING: 'no' })
  const [code] = await relayed.exited
  assert.notEqual(code, 0)
  assert.match(relayed.stderr(), /invalid_status_forwarding/)
  assert.equal(server.sockets.length, 0)
})

test('the default capacity is the most slots a session limit can set', async () => {
  const slots = 'intake-server/src/agents/session/slots.service.ts'
  const max = numberValue(await declaredConstant(slots, 'MAX_SESSION_SLOTS'))
  const relay = 'tooling/deployment/bridge/relay.mjs'
  assert.equal(numberValue(await declaredConstant(relay, 'DEFAULT_RELAY_TURNS')), max)
})

test("pnpm dev waits for the worker's startup check of every held VM turn", async () => {
  const slots = 'intake-server/src/agents/session/slots.service.ts'
  const max = numberValue(await declaredConstant(slots, 'MAX_SESSION_SLOTS'))
  const held = 'intake-server/src/agents/held-capacity.service.ts'
  const check = numberValue(await declaredConstant(held, 'STARTUP_REAP_CHECK_MS'))
  // AGENTS_READY_MS = base + count * each
  const ready = await declaredConstant('tooling/dev.cjs', 'AGENTS_READY_MS')
  assert.ok(ts.isBinaryExpression(ready) && ready.operatorToken.kind === ts.SyntaxKind.PlusToken)
  const perTurn = ready.right
  assert.ok(
    ts.isBinaryExpression(perTurn) && perTurn.operatorToken.kind === ts.SyntaxKind.AsteriskToken,
  )
  assert.equal(numberValue(perTurn.left), max)
  assert.equal(numberValue(perTurn.right), check)
  assert.ok(numberValue(ready.left) > 0)
})

test('relay peer start timeout defaults to 15 s, honours INTAKE_TEST_RELAY_PEER_START_MS, and rejects invalid values', async (t) => {
  const relayFile = 'tooling/deployment/bridge/relay.mjs'
  assert.equal(numberValue(await declaredConstant(relayFile, 'DEFAULT_PEER_START_MS')), 15000)

  const server = await coordinator(t)
  const started = performance.now()
  const relayed = await relay(t, server.port, {
    INTAKE_TEST_RELAY_PEER_START_MS: '300',
    FAKE_PUMP: 'setInterval(() => {}, 1000)',
  })
  await until(
    () => /"event":"relay_peer_start_failed"[^}]*"reason":"timeout"/.test(relayed.stderr()),
    'stuck pump timed out',
    5000,
  )
  assert.ok(
    performance.now() - started < 5000,
    `expected shortened timeout, took ${Math.round(performance.now() - started)} ms`,
  )

  const invalid = spawnSync(
    process.execPath,
    [RELAY, 'bench-agent-test', String(server.port), '/guest', 'runner:test'],
    {
      env: {
        ...process.env,
        INTAKE_VM_CLAUDE_SUBSCRIPTION: '1',
        INTAKE_TEST_RELAY_PEER_START_MS: '0',
      },
      encoding: 'utf8',
      timeout: 10_000,
    },
  )
  assert.notEqual(invalid.status, 0)
  assert.match(invalid.stderr, /invalid_relay_peer_start_ms: 0/)
})
