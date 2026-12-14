const nodeTest = require('node:test')
const assert = require('node:assert/strict')
const { spawn, execFileSync } = require('node:child_process')
const { once } = require('node:events')
const { constants } = require('node:fs')
const {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rm,
  stat,
  utimes,
  unlink,
  writeFile,
} = require('node:fs/promises')
const { connect } = require('node:net')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

const KEEPER = resolve(__dirname, '../deployment/keeper/turn-keeper.mjs')
const CLIENT = resolve(__dirname, '../deployment/keeper/bench-turn.mjs')
const DIGEST = 'a'.repeat(64)
const IMAGE = 'bench-runner:test'
const EXIT_REFUSED = 75

// Stands in for the guest's Docker engine, one file per container under FAKE_DOCKER_ROOT, so
// concurrent calls don't race. `create` and `run` make a container (after FAKE_DOCKER_CREATE_MS,
// while recorded as in flight so an engine restart can end it); the tool worker binds its socket;
// `rm -f` fails while the `rm-failures` counter lasts; `start -ai` echoes its input until its
// container is removed; `ps` lists names. Every call is logged with its caller's pid.
const FAKE_DOCKER = `#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const root = process.env.FAKE_DOCKER_ROOT
const containers = path.join(root, 'containers')
fs.mkdirSync(containers, { recursive: true })
fs.mkdirSync(path.join(root, 'inflight'), { recursive: true })
fs.mkdirSync(path.join(root, 'attached'), { recursive: true })
const args = process.argv.slice(2)
fs.appendFileSync(path.join(root, 'calls.log'), JSON.stringify(args) + '\\n')
const name = () => args[args.indexOf('--name') + 1]
const FAKE_IMAGE_ID = 'sha256:0123abcd'
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
function counter(file) {
  const p = path.join(root, file)
  const n = fs.existsSync(p) ? Number(fs.readFileSync(p, 'utf8')) : 0
  if (n > 0) fs.writeFileSync(p, String(n - 1))
  return n > 0
}
switch (args[0]) {
  case 'create':
  case 'run': {
    // A call that hasn't reached the engine yet: the engine knows nothing of it while it waits.
    sleep(Number(process.env.FAKE_DOCKER_PRESUBMIT_MS || 0))
    // Late for every create, or with a late-creates file only for as many as it counts.
    const lateFile = path.join(root, 'late-creates')
    if (process.env.FAKE_DOCKER_LATE_MS && (!fs.existsSync(lateFile) || counter('late-creates'))) {
      // The daemon registers the container after this CLI call has been given up on.
      const late = require('node:child_process').spawn(
        'sh',
        ['-c', 'sleep "$1"; : > "$2"', 'late', String(process.env.FAKE_DOCKER_LATE_MS / 1000), path.join(containers, name())],
        { detached: true, stdio: 'ignore' },
      )
      fs.writeFileSync(path.join(root, 'inflight', String(late.pid)), '')
      late.unref()
      sleep(60_000)
    }
    const inflight = path.join(root, 'inflight', String(process.pid))
    fs.writeFileSync(inflight, '')
    sleep(Number(process.env.FAKE_DOCKER_CREATE_MS || 0))
    fs.rmSync(inflight, { force: true })
    if (counter('create-failures')) process.exit(1)
    fs.writeFileSync(path.join(containers, name()), JSON.stringify(args))
    if (args.includes('/opt/guest-tools/guest-egress.py') && args.some(a=>a.startsWith('INTAKE_VM_API_KEY_PROVIDER=')) && !process.env.FAKE_DELAY_EGRESS) {
      const mount=args.find(a=>a.endsWith(':/run/egress')).split(':')[0]
      const provider=args.find(a=>a.startsWith('INTAKE_VM_API_KEY_PROVIDER=')).split('=')[1]
      require('node:net').createServer().listen(path.join(mount,provider+'.sock'),()=>process.exit(0))
      break
    }
    if (args.includes('dist/guest/tool-worker.mjs')) {
      const rpc = args.find((a) => a.endsWith(':/run/turn')).split(':')[0]
      require('node:net').createServer().listen(path.join(rpc, 'worker.sock'), () => process.exit(0))
      break
    }
    process.exit(0)
  }
  case 'inspect': {
    const [old, running, recent, unrelated, atBoot, unknown] = args.slice(5)
    const turn = '/bench-turn-11111111-2222-4333-8444-555555555555'
    const before = '2026-12-04T01:59:59.999999999Z'
    process.stdout.write([
      [old, turn, 'exited', before],
      [running, turn, 'running', before],
      [recent, turn, 'exited', '2026-12-04T02:00:00.000000001Z'],
      [atBoot, turn, 'exited', '2026-12-04T02:00:00Z'],
      [unknown, turn, 'exited', 'unreadable'],
      [unrelated, '/bench-turn-debug', 'exited', before]
    ].map(row => row.join(' ')).join('\\n'))
    process.exit(0)
  }
  case 'rm': {
    if (counter('rm-failures')) process.exit(1)
    for (const n of args.slice(2)) fs.rmSync(path.join(containers, n), { force: true })
    process.exit(0)
  }
  case 'image':
    if (process.env.FAKE_IMAGE_INSPECT_FAILS) process.exit(1)
    // The tag's image ID and its handshake label, which FAKE_LABEL sets; unset is no label.
    process.stdout.write(FAKE_IMAGE_ID + ' ' + JSON.stringify(process.env.FAKE_LABEL ?? null) + '\\n')
    process.exit(0)
  case 'ps':
    process.stdout.write(fs.readdirSync(containers).join('\\n') + '\\n')
    process.exit(0)
  case 'start': {
    const file = path.join(containers, args[2])
    if (!fs.existsSync(file)) process.exit(1)
    // Registered so an engine restart can end it, as a real one ends every container's process.
    fs.writeFileSync(path.join(root, 'attached', String(process.pid)), '')
    process.stdin.on('data', (b) => process.stdout.write(b))
    process.stdin.on('end', () => process.exit(0))
    setInterval(() => fs.existsSync(file) || process.exit(137), 50)
    break
  }
  default:
    process.exit(2)
}
`

// An engine restart: ends every create in flight and every attached container process, leaving
// the containers that exist.
const FAKE_RESTART = `#!/bin/sh
echo restart >> "$FAKE_DOCKER_ROOT/restarts.log" || exit 1
for f in "$FAKE_DOCKER_ROOT"/inflight/* "$FAKE_DOCKER_ROOT"/attached/*; do [ -e "$f" ] && kill -9 "$(basename "$f")" 2>/dev/null; rm -f "$f"; done
exit 0
`

/** Every test is bounded, so a hang fails by name instead of stalling the suite. */
const test = (name, body) => nodeTest(name, { timeout: 30_000 }, body)

const runId = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

async function world(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'keeper-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const bin = join(root, 'bin')
  const guestDir = join(root, 'guest')
  const state = join(root, 'var/lib/bench-turn-keeper')
  await mkdir(bin)
  await mkdir(join(guestDir, 'sessions'), { recursive: true })
  await mkdir(state, { recursive: true })
  // Made here, so a fake call killed before it starts still leaves the engine's state readable.
  await mkdir(join(root, 'docker/containers'), { recursive: true })
  await mkdir(join(root, 'docker/inflight'), { recursive: true })
  await mkdir(join(root, 'docker/attached'), { recursive: true })
  // BusyBox flock locks the inherited file description. macOS has no flock command.
  await writeFile(
    join(bin, 'flock'),
    `#!/usr/bin/perl
use Fcntl qw(:flock);
open(my $lock, ">&=$ARGV[0]") or die $!;
if ($ARGV[0] == 8 && !flock($lock, LOCK_EX | LOCK_NB)) {
  open(my $flag, ">", "$ENV{BENCH_TURN_KEEPER_ROOT}/waiting") or die $!;
  close($flag);
}
flock($lock,LOCK_EX) or die $!;
`,
    { mode: 0o755 },
  )
  await writeFile(join(bin, 'docker'), FAKE_DOCKER)
  await writeFile(join(bin, 'restart-docker'), FAKE_RESTART)
  await chmod(join(bin, 'docker'), 0o755)
  await chmod(join(bin, 'restart-docker'), 0o755)
  await writeFile(
    join(state, 'config.json'),
    JSON.stringify({ guest_dir: guestDir, image: IMAGE, digest: DIGEST }),
  )
  // Short, so the tool worker's socket under it stays within the Unix socket path limit.
  const turns = await mkdtemp('/tmp/kt-')
  t.after(() => rm(turns, { recursive: true, force: true }))
  const socket = join(root, 'k.sock')
  const retireSocket = join(root, 'r', 'r.sock')
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    FAKE_DOCKER_ROOT: join(root, 'docker'),
    BENCH_TURN_KEEPER_SOCKET: socket,
    ...options.env,
  }
  const w = { root, bin, guestDir, state, socket, retireSocket, turns, env, keeper: undefined }

  w.startKeeper = async () => {
    const keeper = spawn(
      process.execPath,
      [
        KEEPER,
        ...(options.procStat ? ['--proc-stat', join(root, 'proc-stat')] : []),
        '--state',
        state,
        '--socket',
        socket,
        '--retire-socket',
        retireSocket,
        '--turns',
        turns,
        '--docker',
        join(bin, 'docker'),
        '--restart-docker',
        join(bin, 'restart-docker'),
        '--guest-files',
        'unowned',
        ...(options.createTimeoutMs
          ? ['--create-timeout-ms', String(options.createTimeoutMs)]
          : []),
      ],
      { env, stdio: ['ignore', 'ignore', 'pipe'] },
    )
    let log = ''
    keeper.stderr.on('data', (b) => {
      log += b
    })
    keeper.log = () => log
    t.after(() => keeper.kill('SIGKILL'))
    while (!log.includes('"listening"')) {
      if (keeper.exitCode !== null) {
        assert.fail(`keeper exited: ${log}`)
      }
      await delay(20)
    }
    w.keeper = keeper
    return keeper
  }

  w.client = (args, { input } = {}) => {
    const child = spawn(process.execPath, [CLIENT, ...args], { env, stdio: 'pipe' })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (b) => {
      stdout += b
    })
    child.stderr.on('data', (b) => {
      stderr += b
    })
    if (input !== undefined) {
      child.stdin.end(input)
    }
    child.stderrText = () => stderr
    child.done = once(child, 'close').then(([code]) => ({ code, stdout, stderr }))
    t.after(() => child.kill('SIGKILL'))
    return child
  }

  w.request = async (args) => {
    const { code, stdout } = await w.client(args).done
    return { code, answer: stdout ? JSON.parse(stdout) : undefined }
  }

  w.launch = (id, { kind = 'plain', route = 'claude', input, selector = 'default' } = {}) =>
    w.client(['launch', id, route, kind, 'file', guestDir, IMAGE, selector], { input })

  w.containers = async () => readdir(join(root, 'docker/containers')).catch(() => [])
  w.removed = async (id) =>
    (await stat(join(state, 'runs', `${id}.removed`)).catch(() => null)) !== null
  w.journal = async () => readdir(join(state, 'journal')).catch(() => [])
  w.calls = async () =>
    (await readFile(join(root, 'docker/calls.log'), 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  w.until = async (check, what, ms = 10_000) => {
    const deadline = Date.now() + ms
    while (!(await check())) {
      if (Date.now() > deadline) {
        assert.fail(`timed out waiting for ${what}; keeper log:\n${w.keeper?.log()}`)
      }
      await delay(25)
    }
  }
  return w
}

async function openWorld(t, options) {
  const w = await world(t, options)
  await w.startKeeper()
  assert.equal((await w.request(['open', DIGEST])).code, 0)
  return w
}

test('a plain launch is created by the keeper, carries the turn, and is removed with a record', async (t) => {
  const w = await openWorld(t)
  const id = runId(1)
  const { code, stdout, stderr } = await w.launch(id, { input: 'hello guest\n' }).done
  assert.equal(code, 0)
  assert.equal(stdout, 'hello guest\n')
  const records = stderr
    .split('\n')
    .filter((line) => line.startsWith('{"event":"guest_launch"'))
    .map((line) => JSON.parse(line))
  assert.deepEqual(records, [
    {
      event: 'guest_launch',
      run_id: id,
      role: 'supervisor',
      name: `bench-turn-${id}`,
      image: IMAGE,
      args: (await w.calls())[0],
    },
  ])
  assert.deepEqual(await w.containers(), [])
  assert.ok(await w.removed(id))
  assert.deepEqual(await w.journal(), [])
  const verbs = (await w.calls()).map((args) => args[0])
  assert.deepEqual(verbs.slice(0, 2), ['create', 'start'])
  assert.ok(verbs.includes('rm'))
  const create = (await w.calls())[0]
  // No default yet: the turn mounts no credential, and reads as waiting for login.
  assert.ok(!create.join(' ').includes('claude-versions'))
  assert.ok(!create.join(' ').includes('claude-store'))
  assert.equal(create.at(-1), 'dist/guest/guest-main.mjs')
})

test('a closed keeper refuses every start before Docker is called', async (t) => {
  const w = await world(t)
  await w.startKeeper()
  const { code, stderr } = await w.launch(runId(2), { input: '' }).done
  assert.equal(code, EXIT_REFUSED)
  assert.match(stderr, /"closed"/)
  assert.deepEqual(await w.calls(), [])
})

test('a superseded admission request cannot open, close or drain for the new installer', async (t) => {
  const w = await world(t)
  await w.startKeeper()
  await writeFile(join(w.state, 'install.claim'), 'second\n')
  w.env.BENCH_TURN_INSTALL_CLAIM = 'first'
  for (const args of [['open', DIGEST], ['close'], ['drain', '0']]) {
    assert.deepEqual((await w.request(args)).answer, { ok: false, error: 'install_superseded' })
  }
  assert.equal((await w.request(['status'])).answer.open, false)
  w.env.BENCH_TURN_INSTALL_CLAIM = 'second'
  assert.equal((await w.request(['open', DIGEST])).code, 0)
  w.env.BENCH_TURN_INSTALL_CLAIM = 'first'
  assert.equal((await w.request(['close'])).answer.error, 'install_superseded')
  assert.equal((await w.request(['status'])).answer.open, true)
})

test('a disconnected admission handler finishes before another checkout takes ownership', async (t) => {
  const { claimInstall } = require('../dev/vm-keeper.cjs')
  const w = await world(t)
  await writeFile(join(w.state, 'install.claim'), 'first')
  await w.startKeeper()
  const config = join(w.state, 'config.json')
  const contents = await readFile(config)
  await rm(config)
  execFileSync('mkfifo', [config])
  w.env.BENCH_TURN_INSTALL_CLAIM = 'first'
  const client = w.client(['open', DIGEST])
  // Opening the writer proves that the keeper has reached the config read.
  let writer
  await w.until(async () => {
    try {
      writer = await open(config, constants.O_WRONLY | constants.O_NONBLOCK)
      return true
    } catch (error) {
      if (error.code !== 'ENXIO') throw error
      return false
    }
  }, 'keeper waiting on the config pipe')
  client.kill('SIGKILL')
  await client.done
  const successor = spawn('sh', ['-c', claimInstall('echo claimed'), 'sh', 'second', 'first'], {
    env: { ...w.env, BENCH_TURN_KEEPER_ROOT: w.root },
  })
  t.after(() => successor.kill('SIGKILL'))
  const finished = once(successor, 'close')
  try {
    await w.until(
      async () =>
        successor.exitCode !== null ||
        stat(join(w.root, 'waiting')).then(
          () => true,
          () => false,
        ),
      'successor waiting for handler',
    )
    assert.equal(successor.exitCode, null)
    assert.equal(await readFile(join(w.state, 'install.claim'), 'utf8'), 'first')
  } finally {
    await writer.writeFile(contents)
    await writer.close()
  }
  assert.equal((await finished)[0], 0)
  assert.equal(await readFile(join(w.state, 'install.claim'), 'utf8'), 'second')
  w.env.BENCH_TURN_INSTALL_CLAIM = 'second'
  assert.equal((await w.request(['close'])).code, 0)
  assert.equal((await w.request(['drain', '0'])).code, 0)
  assert.deepEqual(JSON.parse(await readFile(join(w.state, 'admission.json'), 'utf8')), {
    open: false,
  })
})

test('admission opens only for the installed digest, and a malformed installation is refused', async (t) => {
  const w = await world(t)
  await w.startKeeper()
  assert.deepEqual((await w.request(['open', 'b'.repeat(64)])).answer, {
    ok: false,
    error: 'digest_mismatch',
  })
  assert.equal((await w.request(['open', DIGEST])).code, 0)
  for (const [guestDir, image] of [
    [w.guestDir, 'bad image'],
    ['relative/guest', 'runner:test'],
    [`${w.guestDir}/../elsewhere`, 'runner:test'],
  ]) {
    const refused = w.client(
      ['launch', runId(3), 'claude', 'plain', 'file', guestDir, image, 'default'],
      { input: '' },
    )
    assert.match((await refused.done).stderr, /invalid_request/)
  }
  // A qualification run's own guest directory and image are admitted while the keeper is open.
  const other = w.client(
    ['launch', runId(3), 'none', 'plain', 'file', w.root, 'runner:other', 'default'],
    { input: '' },
  )
  assert.equal((await other.done).code, 0)
  assert.ok((await w.calls())[0].includes('runner:other'))
})

test("a launcher's death stops its run, and an overdue stop from another connection ends the attach", async (t) => {
  const w = await openWorld(t)
  const dying = w.launch(runId(4))
  await w.until(async () => (await w.containers()).includes(`bench-turn-${runId(4)}`), 'create')
  dying.kill('SIGKILL')
  await w.until(() => w.removed(runId(4)), 'removal after owner death')
  assert.deepEqual(await w.containers(), [])

  const attached = w.launch(runId(5))
  await w.until(async () => (await w.containers()).includes(`bench-turn-${runId(5)}`), 'create')
  assert.deepEqual((await w.request(['stop', runId(5)])).answer, { ok: true, removed: true })
  const { code } = await attached.done
  assert.notEqual(code, 0)
  assert.ok(await w.removed(runId(5)))
})

test('another connection starting the same run neither steals it nor stops it on close', async (t) => {
  const w = await openWorld(t)
  const owner = w.launch(runId(6))
  await w.until(async () => (await w.containers()).includes(`bench-turn-${runId(6)}`), 'create')
  const duplicate = await w.launch(runId(6), { input: '' }).done
  assert.equal(duplicate.code, EXIT_REFUSED)
  assert.match(duplicate.stderr, /duplicate_run/)
  await delay(200)
  assert.ok((await w.containers()).includes(`bench-turn-${runId(6)}`))
  owner.stdin.end()
  assert.equal((await owner.done).code, 0)
})

test('a launcher killed between start and Docker answering leaves the run journaled until removed', async (t) => {
  const w = await openWorld(t, { env: { FAKE_DOCKER_CREATE_MS: '800' } })
  const id = runId(7)
  const dying = w.launch(id)
  await w.until(async () => (await w.journal()).includes(`${id}.json`), 'journal entry')
  dying.kill('SIGKILL')
  // The create finishes after its launcher died; the keeper still removes what it made.
  await w.until(() => w.removed(id), 'removal', 15_000)
  // The record is written before the entry is cleared.
  await w.until(async () => (await w.journal()).length === 0, 'journal cleared')
  assert.deepEqual(await w.containers(), [])
  const verbs = (await w.calls()).map((args) => args[0])
  assert.ok(verbs.indexOf('create') < verbs.lastIndexOf('rm'))
})

test('a failed removal is retried until Docker lists none of the run', async (t) => {
  const w = await openWorld(t)
  await writeFile(join(w.root, 'docker/rm-failures'), '3').catch(async () => {
    await mkdir(join(w.root, 'docker'), { recursive: true })
    await writeFile(join(w.root, 'docker/rm-failures'), '3')
  })
  const { code } = await w.launch(runId(8), { input: 'x\n' }).done
  assert.equal(code, 0)
  assert.deepEqual(await w.containers(), [])
  assert.ok(await w.removed(runId(8)))
  assert.ok((await w.calls()).filter((args) => args[0] === 'rm').length >= 4)
})

async function writeReapClaim(w, id, { matching = true, sessions = 'sessions' } = {}) {
  const digest = 'c'.repeat(64)
  const relative = `${'1'.repeat(36)}/${'2'.repeat(36)}-1`
  await mkdir(join(w.guestDir, sessions, '1'.repeat(36)), { recursive: true })
  await writeFile(join(w.guestDir, sessions, relative), `${matching ? digest : 'd'.repeat(64)}\n`)
  await writeFile(join(w.turns, id, 'reap/turn'), `${digest} ${relative}\n`)
  return join(w.guestDir, sessions, `${relative}.reaped`)
}

test('a tool launch makes egress, worker and peer, and writes the reap receipt once the worker is gone', async (t) => {
  const w = await openWorld(t)
  const id = runId(9)
  const launch = w.launch(id, { kind: 'tools' })
  await w.until(async () => (await w.containers()).includes(`bench-tool-${id}-peer`), 'peer')
  assert.deepEqual((await w.containers()).sort(), [
    `bench-tool-${id}`,
    `bench-tool-${id}-egress`,
    `bench-tool-${id}-peer`,
  ])
  const receipt = await writeReapClaim(w, id)
  launch.kill('SIGKILL')
  await w.until(() => w.removed(id), 'removal')
  assert.equal(await readFile(receipt, 'utf8'), 'c'.repeat(64) + '\n')
  assert.deepEqual(await w.containers(), [])
  await assert.rejects(stat(join(w.turns, id)))
  const calls = await w.calls()
  // One inspection, before any container.
  assert.equal(calls.filter((a) => a[0] === 'image').length, 1)
  assert.equal(
    calls.findIndex((a) => a[0] === 'image'),
    0,
  )
  const order = calls
    .filter((a) => a[0] !== 'ps' && a[0] !== 'image')
    .map((a) => `${a[0]}:${a[a.indexOf('--name') + 1] ?? ''}`)
  assert.deepEqual(order.slice(0, 3), [
    `run:bench-tool-${id}-egress`,
    `run:bench-tool-${id}`,
    `create:bench-tool-${id}-peer`,
  ])
})

test("a reap claim that doesn't match its session file gets no receipt", async (t) => {
  const w = await openWorld(t)
  const id = runId(10)
  const launch = w.launch(id, { kind: 'tools' })
  await w.until(async () => (await w.containers()).includes(`bench-tool-${id}-peer`), 'peer')
  const receipt = await writeReapClaim(w, id, { matching: false })
  launch.stdin.end()
  await launch.done
  await w.until(() => w.removed(id), 'removal')
  await assert.rejects(stat(receipt))
})

test('a keeper restarted with runs journaled restarts Docker and settles them before answering', async (t) => {
  const w = await openWorld(t)
  const id = runId(11)
  w.launch(id)
  await w.until(async () => (await w.containers()).includes(`bench-turn-${id}`), 'create')
  w.keeper.kill('SIGKILL')
  await once(w.keeper, 'close')
  await w.startKeeper()
  assert.equal((await readFile(join(w.root, 'docker/restarts.log'), 'utf8')).trim(), 'restart')
  assert.deepEqual(await w.containers(), [])
  assert.ok(await w.removed(id))
  assert.deepEqual(await w.journal(), [])
  // Admission is kept across the restart.
  assert.equal((await w.request(['status'])).answer.open, true)
})

test('a keeper restarted with a create in flight ends it through the engine restart', async (t) => {
  const w = await openWorld(t, { env: { FAKE_DOCKER_CREATE_MS: '3000' } })
  const id = runId(12)
  w.launch(id)
  await w.until(
    async () => (await readdir(join(w.root, 'docker/inflight')).catch(() => [])).length > 0,
    'create in flight',
  )
  w.keeper.kill('SIGKILL')
  await once(w.keeper, 'close')
  await w.startKeeper()
  await delay(3200)
  assert.deepEqual(await w.containers(), [])
  assert.ok(await w.removed(id))
})

test('a keeper restarted with nothing journaled leaves Docker alone', async (t) => {
  const w = await openWorld(t)
  w.keeper.kill('SIGKILL')
  await once(w.keeper, 'close')
  await w.startKeeper()
  await assert.rejects(stat(join(w.root, 'docker/restarts.log')))
})

test('close refuses new starts, and drain waits for runs, stops the rest and answers only when empty', async (t) => {
  const w = await openWorld(t)
  const running = w.launch(runId(13))
  await w.until(async () => (await w.containers()).includes(`bench-turn-${runId(13)}`), 'create')
  assert.deepEqual((await w.request(['drain', '100'])).answer, {
    ok: false,
    error: 'admission_open',
  })
  assert.equal((await w.request(['close'])).code, 0)
  assert.equal((await w.launch(runId(14), { input: '' }).done).code, EXIT_REFUSED)
  assert.deepEqual((await w.request(['drain', '300'])).answer, { ok: true, drained: true })
  assert.deepEqual(await w.journal(), [])
  assert.deepEqual(await w.containers(), [])
  assert.notEqual((await running.done).code, 0)
})

test('a start in flight when close arrives is counted by the drain', async (t) => {
  const w = await openWorld(t, { env: { FAKE_DOCKER_CREATE_MS: '700' } })
  const id = runId(15)
  w.launch(id)
  await w.until(async () => (await w.journal()).includes(`${id}.json`), 'journal entry')
  assert.equal((await w.request(['close'])).code, 0)
  assert.deepEqual((await w.request(['drain', '0'])).answer, { ok: true, drained: true })
  assert.deepEqual(await w.containers(), [])
  assert.ok(await w.removed(id))
})

test('removal records older than seven days are pruned when the keeper starts', async (t) => {
  const w = await openWorld(t)
  await w.launch(runId(16), { input: '' }).done
  const record = join(w.state, 'runs', `${runId(16)}.removed`)
  const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
  await utimes(record, old, old)
  w.keeper.kill('SIGKILL')
  await once(w.keeper, 'close')
  await w.startKeeper()
  await assert.rejects(stat(record))
})

test('the keeper socket is the only way in: a connection sending garbage gets invalid_request', async (t) => {
  const w = await openWorld(t)
  const socket = connect(w.socket)
  await once(socket, 'connect')
  socket.write('{"op":"bogus"}\n')
  const [line] = await once(socket, 'data')
  assert.deepEqual(JSON.parse(line), { ok: false, error: 'invalid_request' })
  socket.end()
})

test('a create given up on before Docker answered restarts Docker before the run is cleared', async (t) => {
  const w = await openWorld(t, { createTimeoutMs: 1500, env: { FAKE_DOCKER_LATE_MS: '3000' } })
  const id = runId(30)
  const { code, stderr } = await w.launch(id, { input: '' }).done
  assert.equal(code, EXIT_REFUSED)
  assert.match(stderr, /start_failed/)
  // The refused start still names the container it asked for.
  assert.match(stderr, new RegExp(`"name":"bench-turn-${id}"`))
  await w.until(() => w.removed(id), 'removal')
  assert.equal((await readFile(join(w.root, 'docker/restarts.log'), 'utf8')).trim(), 'restart')
  await delay(3500)
  assert.deepEqual(await w.containers(), [])
  assert.match(w.keeper.log(), /uncertain_create_docker_restart/)
})

test('a receipt that fails to write is retried, and the run stays journaled until it is written', async (t) => {
  const w = await openWorld(t)
  const id = runId(31)
  const launch = w.launch(id, { kind: 'tools' })
  await w.until(async () => (await w.containers()).includes(`bench-tool-${id}-peer`), 'peer')
  const receipt = await writeReapClaim(w, id)
  const sessionDir = join(receipt, '..')
  await chmod(sessionDir, 0o500)
  t.after(() => chmod(sessionDir, 0o700).catch(() => {}))
  launch.kill('SIGKILL')
  await w.until(async () => w.keeper.log().includes('reap_receipt_retry'), 'a retried receipt')
  assert.equal(await w.removed(id), false)
  assert.deepEqual(await w.journal(), [`${id}.json`])
  await chmod(sessionDir, 0o700)
  await w.until(() => w.removed(id), 'removal')
  assert.equal(await readFile(receipt, 'utf8'), 'c'.repeat(64) + '\n')
})

test('a reap claim journaled across a keeper restart still gets its receipt', async (t) => {
  const w = await openWorld(t)
  const id = runId(32)
  w.launch(id, { kind: 'tools' })
  await w.until(async () => (await w.containers()).includes(`bench-tool-${id}-peer`), 'peer')
  const receipt = await writeReapClaim(w, id)
  w.keeper.kill('SIGKILL')
  await once(w.keeper, 'close')
  await w.startKeeper()
  assert.ok(await w.removed(id))
  assert.equal(await readFile(receipt, 'utf8'), 'c'.repeat(64) + '\n')
})

test("a container's launch record reaches the launcher and the keeper's log before Docker answers", async (t) => {
  const w = await openWorld(t, { env: { FAKE_DOCKER_CREATE_MS: '3000' } })
  const id = runId(33)
  const launch = w.launch(id, { input: '' })
  const inflight = async () =>
    (await readdir(join(w.root, 'docker/inflight')).catch(() => [])).length > 0
  await w.until(inflight, 'create in flight')
  await w.until(async () => launch.stderrText().includes('"event":"guest_launch"'), 'record')
  assert.ok(await inflight(), 'the record came before the create finished')
  assert.match(w.keeper.log(), new RegExp(`"event":"guest_launch","run_id":"${id}"`))
  await launch.done
})

test("one run's uncertain create restarts Docker at once, ending the other live turns", async (t) => {
  const w = await openWorld(t, { createTimeoutMs: 1500, env: { FAKE_DOCKER_LATE_MS: '3000' } })
  await writeFile(join(w.root, 'docker/late-creates'), '0')
  const live = runId(40)
  const attached = w.launch(live)
  await w.until(async () => (await w.containers()).includes(`bench-turn-${live}`), 'live turn')
  await writeFile(join(w.root, 'docker/late-creates'), '1')
  const uncertain = runId(41)
  assert.match((await w.launch(uncertain, { input: '' }).done).stderr, /start_failed/)
  // The restart ends the live turn's process, as a real one does; its launcher then stops it.
  assert.notEqual((await attached.done).code, 0)
  await w.until(async () => (await w.removed(uncertain)) && (await w.removed(live)), 'both removed')
  const restarts = await readFile(join(w.root, 'docker/restarts.log'), 'utf8')
  assert.equal(restarts.trim(), 'restart')
  await delay(3500)
  assert.deepEqual(await w.containers(), [])
  assert.equal((await w.launch(runId(43), { input: '' }).done).code, 0)
})

test("a turn directory that can't be removed at first is retried, and the drain then settles", async (t) => {
  const w = await openWorld(t)
  const id = runId(44)
  const launch = w.launch(id, { kind: 'tools' })
  await w.until(async () => (await w.containers()).includes(`bench-tool-${id}-peer`), 'peer')
  await chmod(w.turns, 0o500)
  t.after(() => chmod(w.turns, 0o700).catch(() => {}))
  launch.kill('SIGKILL')
  await w.until(async () => w.keeper.log().includes('turn_dir_removal_retry'), 'a retried removal')
  assert.equal(await w.removed(id), false)
  assert.equal((await w.request(['close'])).code, 0)
  const drain = w.request(['drain', '5000'])
  await delay(300)
  await chmod(w.turns, 0o700)
  assert.deepEqual((await drain).answer, { ok: true, drained: true })
  assert.ok(await w.removed(id))
})

test('a Docker call that ignores SIGTERM still ends at its deadline, as uncertain', async (t) => {
  const { dockerCommand } = await import(join(__dirname, '../deployment/keeper/docker.mjs'))
  const dir = await mkdtemp(join(tmpdir(), 'docker-term-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  // Like `docker run -d`, which forwards SIGTERM to its container instead of exiting.
  const bin = join(dir, 'docker')
  await writeFile(bin, "#!/bin/sh\ntrap '' TERM\nsleep 30\n")
  await chmod(bin, 0o755)
  const began = Date.now()
  const result = await dockerCommand(bin)(['run', '-d'], { timeoutMs: 300 })
  assert.equal(result.code, null)
  assert.ok(Date.now() - began < 3000, 'it answered at its deadline')
})

test('a Docker call a crashed keeper left before it reached Docker is ended before recovery', async (t) => {
  const w = await openWorld(t, { env: { FAKE_DOCKER_PRESUBMIT_MS: '3000' } })
  const id = runId(45)
  w.launch(id, { input: '' })
  await w.until(async () => (await w.calls()).some((call) => call[0] === 'create'), 'create called')
  w.keeper.kill('SIGKILL')
  await once(w.keeper, 'close')
  await w.startKeeper()
  assert.ok(await w.removed(id))
  // Past the moment the orphaned call would have registered its container.
  await delay(3500)
  assert.deepEqual(await w.containers(), [])
})

test("every tool container runs the inspected image ID, and the handshake follows the image's label", async (t) => {
  for (const [label, expected] of [
    ['1', '1'],
    ['0', '0'],
    [undefined, '0'],
    ['yes', '0'],
    ['1 ', '0'],
    ['1 preview', '0'],
  ]) {
    const w = await openWorld(t, { env: label === undefined ? {} : { FAKE_LABEL: label } })
    const id = runId(46)
    const launch = w.launch(id, { kind: 'tools' })
    await w.until(async () => (await w.containers()).includes(`bench-tool-${id}-peer`), 'peer')
    const launched = (await w.calls()).filter((a) => a[0] === 'run' || a[0] === 'create')
    assert.equal(launched.length, 3)
    for (const args of launched) {
      assert.ok(args.includes('sha256:0123abcd'), `${label}: ${args}`)
      assert.ok(!args.includes(IMAGE))
    }
    const endpoints = launched.filter((args) => !args.at(-1).endsWith('guest-egress.py'))
    for (const args of endpoints) {
      assert.ok(args.includes(`INTAKE_VM_RAW_OUTPUT_HANDSHAKE=${expected}`), `${label}: ${args}`)
    }
    // The launch records name the image that runs.
    assert.match(launch.stderrText(), /"image":"sha256:0123abcd"/)
    launch.kill('SIGKILL')
    await w.until(() => w.removed(id), 'removal')
  }
})

test("a tool launch whose image can't be inspected starts nothing", async (t) => {
  const w = await openWorld(t, { env: { FAKE_IMAGE_INSPECT_FAILS: '1' } })
  const id = runId(47)
  const { code, stderr } = await w.launch(id, { kind: 'tools', input: '' }).done
  assert.equal(code, EXIT_REFUSED)
  assert.match(stderr, /start_failed/)
  assert.equal((await w.calls()).filter((a) => a[0] === 'run' || a[0] === 'create').length, 0)
  await w.until(() => w.removed(id), 'removal')
})

test('a keeper whose log can no longer be written keeps serving and cleaning up', async (t) => {
  const w = await openWorld(t)
  // Every later log line fails: the reading end of its stderr is gone, as a full disk fails a file.
  w.keeper.stderr.destroy()
  const id = runId(48)
  const { code } = await w.launch(id, { input: 'hello\n' }).done
  assert.equal(code, 0)
  await w.until(() => w.removed(id), 'removal')
  assert.equal(w.keeper.exitCode, null, 'the keeper still runs')
  assert.equal((await w.request(['status'])).code, 0)
})

const VERSION_A = 'a'.repeat(32)
const VERSION_B = 'b'.repeat(32)

/** A guest versions store for `route` with `versions`, as the management process writes it. */
async function versionsStore(w, route, versions, chosen) {
  const kind = route.endsWith('-key')
    ? route.slice(0, -4) + '-versions/key'
    : route === 'codex'
      ? 'codex-versions/signin'
      : 'claude-versions/token'
  const directory = join(w.guestDir, kind)
  for (const id of versions) {
    await mkdir(join(directory, id), { recursive: true })
    if (route.endsWith('-key'))
      await writeFile(join(directory, id, 'secret'), 'fixture-key', { mode: 0o600 })
  }
  await writeFile(
    join(directory, 'store.json'),
    JSON.stringify({ epoch: 'e'.repeat(32), generation: 1, default: chosen }),
  )
}

/** One request on the retire socket, as a management container's delete sends it. */
async function retireRequest(w, body) {
  const socket = connect(w.retireSocket)
  await once(socket, 'connect')
  socket.write(JSON.stringify(body) + '\n')
  const [line] = await once(socket, 'data')
  socket.end()
  return JSON.parse(line)
}

const mountOf = (args, destination) =>
  args.find((arg) => arg.startsWith('type=bind,') && arg.includes(`,dst=${destination}`))

for (const kind of ['plain', 'tools']) {
  test('a key probe reads local proof without an egress socket on ' + kind, async (t) => {
    const w = await openWorld(t, { env: { FAKE_DELAY_EGRESS: '1' } })
    const id = runId(85)
    const launch = w.launch(id, { kind, route: 'codex-key', selector: 'probe' })
    const guest = await guestCreate(w, id)
    assert.equal(environmentOf(guest).INTAKE_VM_LANE_SELECTOR, 'probe')
    assert.ok(mountOf(guest, '/run/keeper-runs'))
    assert.ok(!(await w.calls()).flat().includes('/opt/guest-tools/guest-egress.py'))
    launch.kill('SIGKILL')
    await w.until(() => w.removed(id), 'removal')
  })
  test('a lost key file is missing before launch on ' + kind, async (t) => {
    const w = await openWorld(t, { env: { FAKE_DELAY_EGRESS: '1' } })
    await versionsStore(w, 'codex-key', [VERSION_A, VERSION_B], VERSION_A)
    await unlink(join(w.guestDir, 'codex-versions/key', VERSION_B, 'secret'))
    const id = runId(81)
    const launch = w.launch(id, { kind, route: 'codex-key', selector: VERSION_B })
    const entry = await journaled(w, id)
    assert.equal(entry.credential_missing, true)
    assert.equal(entry.version_id, null)
    const guest = await guestCreate(w, id)
    assert.equal(environmentOf(guest).INTAKE_VM_CREDENTIAL_MISSING, '1')
    assert.ok(!(await w.calls()).flat().includes('/opt/guest-tools/guest-egress.py'))
    assert.ok(!(await w.calls()).flat().some((arg) => arg.includes('/run/api-key')))
    launch.kill('SIGKILL')
    await w.until(() => w.removed(id), 'removal')
  })
}

test('a key tool turn waits for delayed egress before starting the peer', async (t) => {
  const w = await openWorld(t, { env: { FAKE_DELAY_EGRESS: '1' } })
  await versionsStore(w, 'claude-key', [VERSION_A], VERSION_A)
  const id = runId(86)
  const launch = w.launch(id, { kind: 'tools', route: 'claude-key', selector: VERSION_A })
  const peer = 'bench-tool-' + id + '-peer'
  await w.until(
    async () => (await stat(join(w.turns, id, 'rpc', 'worker.sock')).catch(() => null))?.isSocket(),
    'worker ready',
  )
  // The worker can listen before its upstream does. The peer must still be gated.
  await delay(400)
  assert.ok(!(await w.containers()).includes(peer))
  const socket = require('node:net').createServer()
  t.after(() => socket.close())
  socket.listen(join(w.turns, id, 'egress', 'claude.sock'))
  await once(socket, 'listening')
  await w.until(async () => (await w.containers()).includes(peer), 'peer after egress')
  const sessions = 'claude-key-peer-sessions'
  for (const name of [sessions, 'claude-key-worker-sessions']) {
    assert.ok((await stat(join(w.guestDir, name))).isDirectory())
  }
  const receipt = await writeReapClaim(w, id, { sessions })
  launch.kill('SIGKILL')
  await w.until(() => w.removed(id), 'removal')
  assert.equal(await readFile(receipt, 'utf8'), 'c'.repeat(64) + '\n')
})

test('a plain key turn owns its sidecar until removal, including after launcher loss', async (t) => {
  const w = await openWorld(t)
  await versionsStore(w, 'codex-key', [VERSION_A, VERSION_B], VERSION_A)
  const id = runId(80)
  const launch = w.launch(id, { route: 'codex-key', selector: VERSION_B })
  await w.until(async () => (await w.containers()).includes('bench-turn-' + id), 'plain key turn')
  assert.deepEqual((await w.containers()).sort(), [
    'bench-turn-' + id,
    'bench-turn-' + id + '-egress',
  ])
  const create = (await w.calls()).find((args) => args[0] === 'create')
  assert.equal(
    mountOf(create, '/run/api-key'),
    'type=bind,src=' +
      w.guestDir +
      '/codex-versions/key/' +
      VERSION_B +
      ',dst=/run/api-key,readonly',
  )
  assert.ok((await stat(join(w.guestDir, 'codex-threads/api_key'))).isDirectory())
  assert.equal(mountOf(create, '/run/policy'), undefined)
  assert.deepEqual(JSON.parse(await readFile(join(w.turns, id, 'policy', 'policy.json'), 'utf8')), {
    version: 2,
    route: 'codex-key',
    public_pages: false,
    protected_hosts: [],
  })
  launch.kill('SIGKILL')
  await w.until(() => w.removed(id), 'removal')
  assert.deepEqual(await w.containers(), [])
  await assert.rejects(stat(join(w.turns, id)), { code: 'ENOENT' })
})

test('a turn mounts its route default, resolved and journaled when the keeper starts it', async (t) => {
  const w = await openWorld(t)
  await versionsStore(w, 'claude', [VERSION_A, VERSION_B], VERSION_B)
  const id = runId(50)
  const launch = w.launch(id)
  await w.until(async () => (await w.journal()).includes(`${id}.json`), 'journaled')
  const entry = JSON.parse(await readFile(join(w.state, 'journal', `${id}.json`), 'utf8'))
  assert.equal(entry.version_id, VERSION_B)
  launch.kill('SIGKILL')
  await w.until(() => w.removed(id), 'removal')
  const create = (await w.calls()).find((args) => args[0] === 'create')
  assert.equal(
    mountOf(create, '/run/claude-token'),
    `type=bind,src=${w.guestDir}/claude-versions/token/${VERSION_B},dst=/run/claude-token,readonly`,
  )
})

test('a Codex turn gets its sign-in home and the thread store, with their mount points made', async (t) => {
  const w = await openWorld(t)
  await versionsStore(w, 'codex', [VERSION_A], VERSION_A)
  const id = runId(51)
  const launch = w.launch(id, { route: 'codex' })
  await w.until(async () => (await w.calls()).some((args) => args[0] === 'create'), 'create')
  const create = (await w.calls()).find((args) => args[0] === 'create')
  assert.ok(
    mountOf(create, '/run/codex-state/account').includes(`codex-versions/signin/${VERSION_A}`),
  )
  for (const path of ['sessions', 'archived_sessions', 'thread-writer-locks']) {
    await stat(join(w.guestDir, 'codex-versions/signin', VERSION_A, path))
    await stat(join(w.guestDir, 'codex-threads/subscription', path))
  }
  await stat(join(w.guestDir, 'codex-threads/subscription/sqlite'))
  launch.kill('SIGKILL')
  await w.until(() => w.removed(id), 'removal')
})

test('retire refuses a version a run holds, and a retired version is never mounted until released', async (t) => {
  const w = await openWorld(t)
  await versionsStore(w, 'claude', [VERSION_A], VERSION_A)
  const held = runId(52)
  const launch = w.launch(held)
  await w.until(async () => (await w.journal()).includes(`${held}.json`), 'journaled')
  assert.deepEqual(await retireRequest(w, { op: 'retire', version_id: VERSION_A }), {
    ok: false,
    error: 'in_use',
  })
  launch.kill('SIGKILL')
  // Its record is written just before the run leaves the keeper, which holds the version until then.
  await w.until(async () => (await w.request(['status'])).answer.runs.length === 0, 'no runs')
  assert.deepEqual(await retireRequest(w, { op: 'retire', version_id: VERSION_A }), {
    ok: true,
    retired: true,
  })
  // Still the store's default, but retired: a new turn mounts nothing.
  const later = runId(53)
  const second = w.launch(later)
  await w.until(async () => (await w.journal()).includes(`${later}.json`), 'journaled')
  const entry = JSON.parse(await readFile(join(w.state, 'journal', `${later}.json`), 'utf8'))
  assert.equal(entry.version_id, null)
  second.kill('SIGKILL')
  await w.until(() => w.removed(later), 'removal')
  // The retirement outlives a keeper restart.
  w.keeper.kill('SIGKILL')
  await once(w.keeper, 'close')
  await w.startKeeper()
  assert.deepEqual(await readdir(join(w.state, 'retired')), [VERSION_A])
  assert.deepEqual(await retireRequest(w, { op: 'release', version_id: VERSION_A }), {
    ok: true,
    released: true,
  })
  assert.deepEqual(await readdir(join(w.state, 'retired')), [])
})

test('the retire socket answers retire and release only', async (t) => {
  const w = await openWorld(t)
  for (const body of [
    { op: 'start', run_id: runId(54), route: 'claude', kind: 'plain' },
    { op: 'stop', run_id: runId(54) },
    { op: 'close' },
    { op: 'drain', wait_ms: 0 },
    { op: 'status' },
    { op: 'retire', version_id: 'not-a-version' },
  ]) {
    assert.deepEqual(await retireRequest(w, body), { ok: false, error: 'invalid_request' })
  }
  assert.equal((await w.request(['status'])).answer.open, true)
})

const VERSION_C = 'c'.repeat(32)

/** The journal entry of a run the keeper has journaled. */
async function journaled(w, id) {
  await w.until(async () => (await w.journal()).includes(`${id}.json`), `${id} journaled`)
  return JSON.parse(await readFile(join(w.state, 'journal', `${id}.json`), 'utf8'))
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

/** The create call of the plain turn, or the tool peer's, for one run. */
async function guestCreate(w, id) {
  await w.until(
    async () =>
      (await w.calls()).some(
        (args) => args.includes(`bench-turn-${id}`) || args.includes(`bench-tool-${id}-peer`),
      ),
    `${id} created`,
  )
  return (await w.calls()).find(
    (args) => args.includes(`bench-turn-${id}`) || args.includes(`bench-tool-${id}-peer`),
  )
}

test('`default` resolves once, when the keeper journals the run, and the guest is told what it got', async (t) => {
  const w = await openWorld(t)
  await versionsStore(w, 'claude', [VERSION_A, VERSION_B], VERSION_A)
  const first = runId(60)
  const launch = w.launch(first)
  const entry = await journaled(w, first)
  assert.equal(entry.selector, 'default')
  assert.equal(entry.version_id, VERSION_A)
  assert.equal(entry.credential_missing, false)
  const create = await guestCreate(w, first)
  // A save moves the default after the run was journaled: the run keeps what it resolved.
  await versionsStore(w, 'claude', [VERSION_A, VERSION_B], VERSION_B)
  assert.equal((await journaled(w, first)).version_id, VERSION_A)
  assert.ok(mountOf(create, '/run/claude-token').includes(VERSION_A))
  assert.deepEqual(
    {
      run: environmentOf(create).INTAKE_VM_RUN_ID,
      selector: environmentOf(create).INTAKE_VM_LANE_SELECTOR,
      version: environmentOf(create).INTAKE_VM_CREDENTIAL_VERSION,
      missing: environmentOf(create).INTAKE_VM_CREDENTIAL_MISSING,
    },
    { run: first, selector: 'default', version: VERSION_A, missing: '0' },
  )
  launch.kill('SIGKILL')
  await w.until(() => w.removed(first), 'removal')
  // The next run resolves the new default.
  const second = runId(61)
  const next = w.launch(second)
  assert.equal((await journaled(w, second)).version_id, VERSION_B)
  next.kill('SIGKILL')
  await w.until(() => w.removed(second), 'removal')
})

test('an explicit version is mounted; a missing or retired one, or a default of none, mounts nothing and says so', async (t) => {
  const w = await openWorld(t)
  await versionsStore(w, 'claude', [VERSION_A, VERSION_B], VERSION_A)
  const cases = [
    { id: runId(62), selector: VERSION_B, version: VERSION_B, missing: false },
    { id: runId(63), selector: VERSION_C, version: null, missing: true },
  ]
  for (const { id, selector, version, missing } of cases) {
    const launch = w.launch(id, { selector })
    const entry = await journaled(w, id)
    assert.deepEqual(
      [entry.selector, entry.version_id, entry.credential_missing],
      [selector, version, missing],
      selector,
    )
    const create = await guestCreate(w, id)
    assert.equal(Boolean(mountOf(create, '/run/claude-token')), !missing, selector)
    assert.equal(environmentOf(create).INTAKE_VM_CREDENTIAL_MISSING, missing ? '1' : '0')
    assert.equal(environmentOf(create).INTAKE_VM_CREDENTIAL_VERSION, version ?? 'none')
    launch.kill('SIGKILL')
    await w.until(() => w.removed(id), 'removal')
  }
  assert.deepEqual(await retireRequest(w, { op: 'retire', version_id: VERSION_B }), {
    ok: true,
    retired: true,
  })
  const retired = runId(64)
  const launch = w.launch(retired, { selector: VERSION_B })
  const entry = await journaled(w, retired)
  assert.deepEqual([entry.version_id, entry.credential_missing], [null, true])
  launch.kill('SIGKILL')
  await w.until(() => w.removed(retired), 'removal')
  // Signed out: the default is none.
  await versionsStore(w, 'claude', [VERSION_A], null)
  const signedOut = runId(65)
  const out = w.launch(signedOut)
  const none = await journaled(w, signedOut)
  assert.deepEqual([none.version_id, none.credential_missing], [null, true])
  out.kill('SIGKILL')
  await w.until(() => w.removed(signedOut), 'removal')
})

test('a probe mounts no credential and can read removal records, which hold no more than their time', async (t) => {
  const w = await openWorld(t)
  await versionsStore(w, 'claude', [VERSION_A], VERSION_A)
  const earlier = runId(66)
  await w.launch(earlier, { input: '' }).done
  await w.until(() => w.removed(earlier), 'an earlier run removed')
  for (const kind of ['plain', 'tools']) {
    const id = kind === 'plain' ? runId(67) : runId(68)
    const launch = w.launch(id, { selector: 'probe', kind })
    const entry = await journaled(w, id)
    assert.deepEqual(
      [entry.selector, entry.version_id, entry.credential_missing],
      ['probe', null, false],
    )
    const create = await guestCreate(w, id)
    assert.equal(mountOf(create, '/run/claude-token'), undefined, kind)
    assert.equal(
      mountOf(create, '/run/keeper-runs'),
      `type=bind,src=${join(w.state, 'runs')},dst=/run/keeper-runs,readonly`,
      kind,
    )
    assert.deepEqual(
      [
        environmentOf(create).INTAKE_VM_LANE_SELECTOR,
        environmentOf(create).INTAKE_VM_CREDENTIAL_VERSION,
        environmentOf(create).INTAKE_VM_CREDENTIAL_MISSING,
      ],
      ['probe', 'none', '0'],
    )
    launch.kill('SIGKILL')
    await w.until(() => w.removed(id), 'removal')
  }
  // A turn's own launch never sees the records.
  const turn = runId(69)
  const launch = w.launch(turn)
  assert.equal(mountOf(await guestCreate(w, turn), '/run/keeper-runs'), undefined)
  launch.kill('SIGKILL')
  await w.until(() => w.removed(turn), 'removal')
  // Openable by name by the guest user, but not listable.
  assert.equal((await stat(join(w.state, 'runs'))).mode & 0o777, 0o711)
  const record = join(w.state, 'runs', `${earlier}.removed`)
  assert.equal((await stat(record)).mode & 0o777, 0o644)
  assert.ok(!Number.isNaN(Date.parse(await readFile(record, 'utf8'))))
})

test('a start with no selector, or one its route cannot take, is refused before Docker is called', async (t) => {
  const w = await openWorld(t)
  await versionsStore(w, 'claude', [VERSION_A], VERSION_A)
  for (const [route, selector] of [
    ['claude', undefined],
    ['claude', 'latest'],
    ['claude', VERSION_A.toUpperCase()],
    ['none', VERSION_A],
  ]) {
    const args = ['launch', runId(70), route, 'plain', 'file', w.guestDir, IMAGE]
    const refused = w.client(selector === undefined ? args : [...args, selector], { input: '' })
    assert.match((await refused.done).stderr, /invalid_request/, `${route} ${selector}`)
  }
  assert.deepEqual(await w.calls(), [])
  // The general route takes the default, which mounts nothing and is not missing.
  const general = runId(71)
  const launch = w.launch(general, { route: 'none' })
  const entry = await journaled(w, general)
  assert.deepEqual([entry.version_id, entry.credential_missing], [null, false])
  launch.kill('SIGKILL')
  await w.until(() => w.removed(general), 'removal')
})

test('the keeper sweeps only stopped turns strictly before the kernel boot time by full ID', async (t) => {
  const w = await world(t, { procStat: true })
  const procStat = join(w.root, 'proc-stat')
  const bootSeconds = Date.parse('2026-12-04T02:00:00Z') / 1000
  await writeFile(procStat, `cpu  1 2 3\nbtime ${bootSeconds}\nprocesses 9\n`)
  await w.startKeeper()
  const id = 'a'.repeat(64)
  assert.notEqual((await w.request(['sweep', 'unrelated'])).code, 0)
  const keep = ['b', 'c', 'd', 'e', 'f'].map((hex) => hex.repeat(64))
  const sweep = () => w.request(['sweep', id, ...keep])
  assert.deepEqual((await sweep()).answer, { ok: true, removed: 1 })
  await writeFile(procStat, 'btime unknown\n')
  assert.deepEqual((await sweep()).answer, { ok: true, removed: 0 })
  await rm(procStat)
  assert.deepEqual((await sweep()).answer, { ok: true, removed: 0 })
  const calls = (await w.calls()).filter((args) => args[0] === 'rm')
  assert.deepEqual(calls, [['rm', id]])
})
