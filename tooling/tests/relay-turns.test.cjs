const test = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { chmod, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises')
const { createServer } = require('node:net')
const { createRequire } = require('node:module')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

const RELAY = resolve(__dirname, '../deployment/bridge/relay.mjs')
const MARKER = 'bench-turn-claimed'
const OFFER = 'bench-lane/1 claude tools\n'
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

// Stands in for Lima. A tool turn runs FAKE_LANE; removing a container succeeds; the status and
// catalogue pumps fail, which the relay retries apart from its turns. Each guest command is
// logged to FAKE_LIMACTL_LOG, when set, before it runs, and its exact arguments to
// FAKE_LIMACTL_ARGS as one JSON array a line.
const FAKE_LIMACTL = `#!/bin/sh
shift 3
[ "$1" = sudo ] && shift
if [ -n "$FAKE_LIMACTL_LOG" ]; then printf '%s %s %s %s\\n' "$1" "$2" "$3" "$4" >> "$FAKE_LIMACTL_LOG"; fi
if [ -n "$FAKE_LIMACTL_ARGS" ]; then node -e 'console.log(JSON.stringify(process.argv.slice(1)))' "$@" >> "$FAKE_LIMACTL_ARGS"; fi
case "$1" in
  sh) exec node -e "$FAKE_LANE" ;;
  docker) [ "$2" = rm ] && exit 0; exit 1 ;;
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
        socket.write('go\n')
      }
    })
    sockets.push(socket)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    for (const socket of sockets) {
      socket.destroy()
    }
    server.close()
  })
  const open = () => sockets.filter((socket) => !socket.destroyed)
  /** Waits for the socket's offer, then asks for its guest and sends it `text`. */
  const start = async (socket, text) => {
    await until(() => received.get(socket) === offer, 'lane offer')
    socket.write('go\n' + (text ?? ''))
  }
  return {
    port: server.address().port,
    sockets,
    open,
    received: (socket) => received.get(socket),
    start,
  }
}

async function relay(t, port, env = {}) {
  const root = await mkdtemp(join(tmpdir(), 'relay-turns-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, 'limactl'), FAKE_LIMACTL)
  await chmod(join(root, 'limactl'), 0o755)
  const child = spawn(
    process.execPath,
    [RELAY, 'bench-agent-test', String(port), '/guest', 'runner:test'],
    {
      detached: true,
      stdio: ['ignore', 'ignore', 'pipe'],
      env: {
        PATH: env.PATH ?? root + ':' + process.env.PATH,
        INTAKE_VM_CLAUDE_SUBSCRIPTION: '1',
        INTAKE_VM_BUILTIN_TOOLS: '1',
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
  t.after(() => {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      /* Already gone. */
    }
  })
  return { child, exited, stderr: () => stderr }
}

async function until(condition, label, boundMs = 10_000) {
  const deadline = Date.now() + boundMs
  while (!condition()) {
    if (Date.now() > deadline) {
      assert.fail(label)
    }
    await delay(25)
  }
}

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
  // A tool route hands the turn to tool-turn.sh, which records its own containers.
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

test('a plain-route launch records the supervisor container the relay starts', async (t) => {
  const server = await coordinator(t, { autoStart: true, offer: 'bench-lane/1 claude plain\n' })
  const root = await mkdtemp(join(tmpdir(), 'relay-args-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const argsLog = join(root, 'args.jsonl')
  const relayed = await relay(t, server.port, {
    INTAKE_VM_BUILTIN_TOOLS: '',
    INTAKE_VM_RELAY_TURNS: '1',
    FAKE_LIMACTL_ARGS: argsLog,
  })
  await until(() => launches(relayed.stderr()).length > 0, 'launch record')
  const [launch] = launches(relayed.stderr())
  assert.equal(launch.role, 'supervisor')
  assert.equal(launch.image, 'runner:test')
  assert.equal(launch.lane_port, server.sockets[0].remotePort)
  assert.deepEqual(launch.args.slice(-5), [
    'runner:test',
    'node',
    '--no-experimental-strip-types',
    '--enable-source-maps',
    'dist/guest/guest-main.mjs',
  ])
  assert.ok(launch.args.includes('bench-turn-' + launch.run_id), launch.args.join(' '))
  // The record is what the engine was handed: the guest command less `docker`.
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
      .filter((call) => call[0] === 'docker' && call[1] === 'run')
  }
  assert.deepEqual(calls[0].slice(1), launch.args)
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

/** The guest commands the relay ran, one line each, as the fake Lima logged them. */
async function guestCommands(t) {
  const root = await mkdtemp(join(tmpdir(), 'relay-commands-'))
  t.after(() => rm(root, { recursive: true, force: true }))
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
  // Longer than the first status retry, which a forwarding relay makes at once and after 1 s.
  await delay(2500)
  const logged = await commands.read()
  assert.match(logged, /^sh -c /m, 'the turn ran')
  assert.doesNotMatch(logged, /docker exec/, logged)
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
  const slots = 'intake-server/src/agents/session/slots.ts'
  const max = numberValue(await declaredConstant(slots, 'MAX_SESSION_SLOTS'))
  const relay = 'tooling/deployment/bridge/relay.mjs'
  assert.equal(numberValue(await declaredConstant(relay, 'DEFAULT_RELAY_TURNS')), max)
})

test("pnpm dev waits for the worker's startup check of every held VM turn", async () => {
  const slots = 'intake-server/src/agents/session/slots.ts'
  const max = numberValue(await declaredConstant(slots, 'MAX_SESSION_SLOTS'))
  const held = 'intake-server/src/agents/held-capacity.ts'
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
