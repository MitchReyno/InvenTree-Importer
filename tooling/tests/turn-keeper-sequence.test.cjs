// Random sequences of the events a keeper sees, from fixed seeds, with its invariants checked after
// every step. The keeper and its journal run in this process against a modelled Docker engine, so
// an event can land between any two of the keeper's Docker calls, including within a tool launch.
// Each step waits until the model is idle, so a seed replays exactly. To replay a printed sequence,
// set KEEPER_SEQUENCE_REPLAY to its lines (without the `--` markers); KEEPER_SEQUENCE_SEED and
// KEEPER_SEQUENCE_SEEDS pick the seeds, and KEEPER_SEQUENCE_TRACE prints every sequence.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { chmod, mkdir, mkdtemp, rm, stat, writeFile } = require('node:fs/promises')
const { createServer } = require('node:net')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

const KEEPER_DIR = resolve(__dirname, '../deployment/keeper')
const DIGEST = 'd'.repeat(64)
const SEEDS = Number(process.env.KEEPER_SEQUENCE_SEEDS || 40)
const STEPS = 30

/** Mulberry32: a small seeded generator, so a failing sequence replays exactly. */
function generator(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })
/** `docker image inspect`'s answer: the image's ID and its handshake label. */
const INSPECTED = ok('sha256:0123abcd "1"\n')

/**
 * The engine as the keeper relies on it (`keeper.mjs`, `docker.mjs`):
 * - `create` and `run -d` answer when the test says; a call the CLI gave up on (code null) may
 *   still register its container later, until the engine restarts;
 * - a started tool worker opens its socket under the run's `rpc` directory (`waitForSocket`) some
 *   time after its `run -d` answers;
 * - a launcher's `docker start` runs any existing container, even one created before a restart;
 * - while stalled, `rm` and `ps` time out (code null), until a restart or a `recover` event;
 * - `rm -f` removes what exists and `ps` lists what exists;
 * - a restart takes time: when it begins, the old engine's requests and every container's process
 *   end, so every attached launcher exits, and the containers remain; it returns on its own event,
 *   and a request reaching the new engine meanwhile can still register. A CLI call still running across it can reach the new engine, so only
 *   the keeper's `endOrphanCalls` ends one: it is killed (code null), and a request it already
 *   sent may still register until the restart;
 * - a started worker can exit before it opens its socket.
 */
class Engine {
  constructor({ violations, keeper, onRestart, deadlineMs }) {
    this.deadlineMs = deadlineMs
    this.violations = violations
    this.keeper = keeper
    this.onRestart = onRestart
    this.containers = new Set()
    this.pending = []
    this.late = []
    this.sockets = []
    this.workers = []
    this.running = new Set()
    this.socketWaiters = new Map()
    this.exitedWorkers = new Set()
    this.restarting = []
    this.lost = new Set()
    this.killed = []
    this.teardown = []
    this.rmWedged = false
    // The keeper's clock: it moves only on `timePasses`, so a deadline passes at a chosen step.
    this.clock = 0
    this.lastRestartAt = -Infinity
    this.peers = new Set()
    this.stalled = false
    this.restarts = 0
    this.rmFailures = 0
  }

  async docker(args) {
    switch (args[0]) {
      case 'create':
      case 'run':
        if (args[args.indexOf('--name') + 1].endsWith('-peer')) {
          this.peers.add(args[args.indexOf('--name') + 1])
        }
        return new Promise((answer) =>
          this.pending.push({ name: args[args.indexOf('--name') + 1], args, answer }),
        )
      case 'rm':
      case 'ps':
        // Answered by an event, so a reply can land before or after anything else.
        return new Promise((answer) => this.teardown.push({ args, answer }))
      case 'image':
        return INSPECTED
      default:
        return { code: 2, stdout: '', stderr: `unmodelled ${args[0]}` }
    }
  }

  // TODO(#584): the result comes from the engine at delivery, not from when the engine ran the call.
  /** Answers a teardown call as the engine stands now; stalled, or `rm` wedged, it times out. */
  answerTeardown(call) {
    const [verb, ...rest] = call.args
    if (this.stalled || (verb === 'rm' && this.rmWedged)) {
      return call.answer({ code: null, stdout: '', stderr: 'timed out' })
    }
    if (verb === 'ps') return call.answer(ok([...this.containers].join('\n') + '\n'))
    if (this.rmFailures > 0) {
      this.rmFailures -= 1
      return call.answer({ code: 1, stdout: '', stderr: 'injected' })
    }
    for (const removed of rest.slice(1)) {
      this.containers.delete(removed)
      this.running.delete(removed)
      // A removed worker never opens its socket.
      for (const worker of this.workers.filter((w) => w.name === removed)) {
        this.workers.splice(this.workers.indexOf(worker), 1)
        this.socketWaiters.get(worker.socket)?.(false)
        this.socketWaiters.delete(worker.socket)
      }
    }
    call.answer(ok())
  }

  take(index) {
    return this.pending.splice(index, 1)[0]
  }

  succeed(create) {
    this.containers.add(create.name)
    const rpc = create.args.find((arg) => arg.endsWith(':/run/turn'))
    if (create.args.includes('dist/guest/tool-worker.mjs') && rpc) {
      this.workers.push({ name: create.name, socket: join(rpc.split(':')[0], 'worker.sock') })
    }
    create.answer(ok())
  }

  /** The worker's process opens its socket, if its container still exists. */
  async workerReady(worker) {
    if (this.containers.has(worker.name)) {
      const server = createServer()
      this.sockets.push(server)
      await new Promise((listening) => {
        server.once('error', listening)
        server.listen(worker.socket, listening)
      })
    }
    this.socketWaiters.get(worker.socket)?.(this.containers.has(worker.name))
    this.socketWaiters.delete(worker.socket)
  }

  /** Resolves true once the worker's socket opens, false once it never will. */
  socketOpened(path) {
    return new Promise((opened) => this.socketWaiters.set(path, opened))
  }

  async restart() {
    // Each restart needs a cause: a create lost since the last one began (one already covered
    // needs none), a stalled engine or a wedged `rm`, or a removal deadline's worth of time since
    // the last restart. A result from before a restart is never a cause.
    // TODO(#593): the first restart is free, and a restart's own sweep can supply its cause.
    const overdue = this.clock - this.lastRestartAt >= this.deadlineMs
    if (this.lost.size === 0 && !this.stalled && !this.rmWedged && !overdue) {
      this.violations.push('Docker restarted without a cause since the last restart')
    }
    this.lastRestartAt = this.clock
    this.rmWedged = false
    // Teardown calls in flight are left to their events: their replies, or their timeouts, can
    // land after the restart has finished.
    this.lost.clear()
    this.restarts += 1
    this.stalled = false
    this.late = []
    this.running.clear()
    // Every worker's process ended before it opened its socket.
    for (const worker of this.workers.splice(0)) this.socketWaiters.get(worker.socket)?.(false)
    this.socketWaiters.clear()
    this.onRestart()
    return new Promise((done) => this.restarting.push(() => done(ok())))
  }

  restartDone() {
    const done = this.restarting.shift()
    done?.()
    return Boolean(done)
  }

  /**
   * `endOrphanCalls`: every create or run call still running is killed. The keeper may only see a
   * killed call's result later, even after the restart (`killedCallReturns`).
   */
  endCalls() {
    for (const create of this.pending.splice(0)) {
      this.late.push({ name: create.name, runId: create.name.match(/[0-9a-f-]{36}/)[0] })
      this.lost.add(create.name)
      this.killed.push(create)
    }
    return ok()
  }

  killedCallReturns() {
    const create = this.killed.shift()
    create?.answer({ code: null, stdout: '', stderr: 'killed' })
    return create?.name
  }

  close() {
    for (const server of this.sockets) server.close()
  }
}

async function scenario(seed) {
  const [{ TurnKeeper, REMOVAL_DEADLINE_MS }, { Journal }] = await Promise.all([
    import(join(KEEPER_DIR, 'keeper.mjs')),
    import(join(KEEPER_DIR, 'journal.mjs')),
  ])
  const root = await mkdtemp(join(tmpdir(), 'keeper-seq-'))
  // Short, so a worker socket's path stays within the Unix limit.
  const turnsDir = await mkdtemp('/tmp/ks-')
  const violations = []
  const trace = []
  const random = generator(seed)
  // A printed sequence replays by name, whatever the timing: KEEPER_SEQUENCE_REPLAY holds its lines.
  const replay = process.env.KEEPER_SEQUENCE_REPLAY?.split('\n').map((line) =>
    line.trim().split(' '),
  )
  let replayed
  const pick = (items, key) => {
    if (replay) return items.find((item) => key(item) === replayed[1])
    return items[Math.floor(random() * items.length)]
  }
  const started = new Map()
  let keeper
  const engine = new Engine({
    deadlineMs: REMOVAL_DEADLINE_MS,
    violations,
    keeper: () => keeper,
    // Every attached launcher's container process ended; its launcher exits.
    onRestart: () => {
      for (const run of started.values()) {
        if (run.outcome === 'attached') keeper.ownerGone(run.owner)
      }
    },
  })
  // A run settled while a create it gave up on could still register would leak that container.
  class CheckedJournal extends Journal {
    async settle(runId) {
      if (engine.pending.some((call) => call.name.includes(runId))) {
        violations.push(`${runId} settled with a Docker call still running`)
      }
      if (engine.late.some((late) => late.runId === runId)) {
        violations.push(`${runId} settled before its late create was fenced by a restart`)
      }
      return super.settle(runId)
    }
  }
  // Retries every few milliseconds rather than backing off to seconds, and waits for a worker's
  // socket on the engine's word rather than by polling; the timing is all either changes.
  class QuickKeeper extends TurnKeeper {
    async waitForSocket(path) {
      if (!(await engine.socketOpened(path))) throw new Error('worker_socket_missing')
    }

    async untilSucceeded(event, action) {
      for (;;) {
        const result = await action()
        if (result.code === 0) return result
        await delay(5)
      }
    }
  }
  const journal = new CheckedJournal(join(root, 'state'))
  keeper = new QuickKeeper({
    journal,
    docker: (args) => engine.docker(args),
    restartDocker: () => engine.restart(),
    endOrphanCalls: async () => engine.endCalls(),
    now: () => engine.clock,
    turnsDir,
    ownsGuestFiles: false,
  })
  await keeper.recover()
  await writeFile(join(root, 'state/config.json'), JSON.stringify({ digest: DIGEST }))
  await keeper.open(DIGEST)

  const drains = []
  let next = 1
  const runId = () => `00000000-0000-4000-8000-${String(next++).padStart(12, '0')}`
  const settled = (id) => !keeper.runs.has(id)
  const takePending = () => {
    const create = pick(engine.pending, (pending) => pending.name)
    if (create) engine.pending.splice(engine.pending.indexOf(create), 1)
    return create
  }
  // Waits until nothing in the model has changed for a while, so the next event meets the same
  // state on every run of a seed, however loaded the machine is.
  const state = () =>
    JSON.stringify([
      engine.pending.map((pending) => pending.name),
      [...keeper.runs.values()].map(({ entry, removal, fenced }) => [
        entry.run_id,
        entry.phase,
        entry.uncertain,
        Boolean(removal),
        fenced,
      ]),
      [...started.values()].map((run) => run.outcome),
      [...engine.containers],
      engine.restarts,
      engine.workers.length,
      engine.killed.length,
      engine.restarting.length,
      engine.teardown.length,
      engine.clock,
    ])
  // Pending file work: the keeper only ever waits on that, on the engine, or on a retry timer.
  const fileWork = () =>
    process
      .getActiveResourcesInfo()
      .some((type) => type.startsWith('FSReq') || type.endsWith('CloseReq'))
  const quiesce = async () => {
    let last = state()
    for (let still = 0, rounds = 0; still < 3 && rounds < 2000; rounds += 1) {
      await delay(2)
      const now = state()
      still = now === last && !fileWork() ? still + 1 : 0
      last = now
    }
  }
  // The CLI gives up; the engine may still register the container until it restarts.
  const timeOut = (create) => {
    engine.late.push({ name: create.name, runId: create.name.match(/[0-9a-f-]{36}/)[0] })
    engine.lost.add(create.name)
    create.answer({ code: null, stdout: '', stderr: 'timed out' })
  }

  // TODO(#598): no event crashes and rebuilds the keeper, and no run writes a reap claim.
  const events = {
    start() {
      const id = runId()
      const owner = { gone: false }
      // Admission is decided before `start` first awaits, so this counts the restarts before it.
      const run = { owner, outcome: 'pending', epoch: engine.restarts }
      started.set(id, run)
      keeper
        .start(
          {
            run_id: id,
            route: 'claude',
            kind: 'tools',
            delivery: 'file',
            guest_dir: join(root, 'guest'),
            image: 'bench-intake-runner:test',
            selector: 'default',
          },
          owner,
        )
        .then(
          () => (run.outcome = 'answered'),
          (error) => (run.outcome = error.code ?? error.message),
        )
      return id
    },
    answer() {
      const create = takePending()
      if (!create) return 'none'
      engine.succeed(create)
      return create.name
    },
    async workerReady() {
      const worker = pick(engine.workers, (w) => w.name)
      if (!worker) return 'none'
      engine.workers.splice(engine.workers.indexOf(worker), 1)
      await engine.workerReady(worker)
      return worker.name
    },
    restartDone() {
      return engine.restartDone() ? 'restart returns' : 'none'
    },
    teardownReply() {
      const call = pick(engine.teardown, (c) => c.args.slice(0, 1).concat(c.args.at(-1)).join(' '))
      if (!call) return 'none'
      engine.teardown.splice(engine.teardown.indexOf(call), 1)
      engine.answerTeardown(call)
      return call.args.slice(0, 1).concat(call.args.at(-1)).join(' ')
    },
    wedgeRm() {
      engine.rmWedged = true
      return 'rm hangs'
    },
    timePasses() {
      engine.clock += REMOVAL_DEADLINE_MS + 1000
      return 'a removal deadline passes'
    },
    killedCallReturns() {
      return engine.killedCallReturns() ?? 'none'
    },
    workerExits() {
      const worker = pick(engine.workers, (w) => w.name)
      if (!worker) return 'none'
      engine.workers.splice(engine.workers.indexOf(worker), 1)
      engine.exitedWorkers.add(worker.name)
      engine.socketWaiters.get(worker.socket)?.(false)
      engine.socketWaiters.delete(worker.socket)
      return worker.name
    },
    attach() {
      const answered = [...started].filter(([, run]) => run.outcome === 'answered')
      const chosen = pick(answered, ([id]) => id)
      if (!chosen) return 'none'
      const [id, run] = chosen
      run.outcome = 'attached'
      const name = `bench-tool-${id}-peer`
      if (engine.containers.has(name)) engine.running.add(name)
      return id
    },
    fail() {
      const create = takePending()
      if (!create) return 'none'
      create.answer({ code: 1, stdout: '', stderr: 'create failed' })
      return create.name
    },
    timeout() {
      const create = takePending()
      if (!create) return 'none'
      timeOut(create)
      return create.name
    },
    lateRegistration() {
      const late = engine.late.shift()
      if (!late) return 'none'
      engine.containers.add(late.name)
      return late.name
    },
    stall() {
      engine.stalled = true
      return 'Docker stalls'
    },
    recover() {
      engine.stalled = false
      return 'Docker recovers'
    },
    stop() {
      const id = pick(
        [...started.keys()].filter((key) => !settled(key)),
        (key) => key,
      )
      if (!id) return 'none'
      keeper.stop(id).catch((error) => violations.push(`stop ${id}: ${error.message}`))
      return id
    },
    ownerGone() {
      const chosen = pick(
        [...started].filter(([, run]) => !run.owner.gone),
        ([key]) => key,
      )
      if (!chosen) return 'none'
      const [id, run] = chosen
      keeper.ownerGone(run.owner)
      return id
    },
    rmFailure() {
      engine.rmFailures += 1
      return 'next rm fails'
    },
    async closeAndDrain() {
      await keeper.close()
      // TODO(#595): the answer is checked only after final cleanup, not when it arrives.
      drains.push(keeper.drain(0).catch((error) => error.code))
      return 'drain'
    },
    async reopen() {
      await keeper.open(DIGEST)
      return 'open'
    },
  }
  const weights = [
    ['start', 5],
    ['answer', 6],
    ['workerReady', 2],
    ['workerExits', 1],
    ['restartDone', 2],
    ['killedCallReturns', 2],
    ['teardownReply', 6],
    ['wedgeRm', 1],
    ['timePasses', 1],
    ['attach', 3],
    ['fail', 1],
    ['timeout', 2],
    ['lateRegistration', 2],
    ['stall', 1],
    ['recover', 1],
    ['stop', 3],
    ['ownerGone', 2],
    ['rmFailure', 1],
    ['closeAndDrain', 1],
    ['reopen', 1],
  ]
  const total = weights.reduce((sum, [, weight]) => sum + weight, 0)
  const choose = () => {
    let roll = random() * total
    for (const [name, weight] of weights) {
      roll -= weight
      if (roll < 0) return name
    }
    return weights[0][0]
  }

  const fail = (message) =>
    assert.fail(`seed ${seed}: ${message}\nsequence:\n  ${trace.join('\n  ')}`)
  try {
    for (let step = 0; step < (replay ? replay.length : STEPS); step += 1) {
      if (replay) replayed = replay[step]
      const name = replay ? replayed[0] : choose()
      trace.push(`${name} ${await events[name]()}`)
      await quiesce()
      if (violations.length > 0) fail(violations.join('; '))
    }
    // Docker answers, except that a stall lasts until the keeper restarts it: a stalled engine
    // never recovers on its own here, so the keeper must. Every run admitted before
    // a restart must then be ended by it, with no launcher stopping it.
    const answerAll = async () => {
      if (!engine.stalled) {
        while (engine.pending.length > 0) engine.succeed(engine.take(0))
      } else if (engine.pending.length > 0) {
        while (engine.pending.length > 0) timeOut(engine.take(0))
      }
      for (const worker of engine.workers.splice(0)) await engine.workerReady(worker)
      while (engine.restartDone());
      while (engine.killedCallReturns());
      for (const call of engine.teardown.splice(0)) engine.answerTeardown(call)
      // Time moves on, so a removal held by a stall or a hung `rm` reaches its deadline.
      engine.clock += 1000
    }
    trace.push('-- runs from before a restart end without their launchers')
    const fenced = () =>
      [...started].filter(([id, run]) => run.epoch < engine.restarts && !settled(id))
    const ending = Date.now() + 10_000
    while (fenced().length > 0) {
      if (Date.now() > ending) {
        fail(`not ended by a restart: ${fenced().map(([id]) => id)}`)
      }
      await answerAll()
      await delay(10)
    }
    // Every launcher exits without a stop, so each run must settle through its owner's departure
    // alone. A stalled engine stays stalled: its pending creates time out, and only the keeper's
    // restart can unstall it.
    trace.push('-- every launcher exits')
    for (const run of started.values()) keeper.ownerGone(run.owner)
    const deadline = Date.now() + 20_000
    while (keeper.runs.size > 0 || engine.pending.length > 0) {
      if (Date.now() > deadline) {
        fail(
          `stuck: runs ${JSON.stringify([...keeper.runs.values()].map((run) => run.entry))}, ` +
            `pending ${engine.pending.length}, stalled ${engine.stalled}, restarts ${engine.restarts}`,
        )
      }
      await answerAll()
      await delay(10)
    }
    if (process.env.KEEPER_SEQUENCE_TRACE) console.log(`seed ${seed}:\n  ${trace.join('\n  ')}`)
    await keeper.close()
    assert.deepEqual(await keeper.drain(0), { drained: true }, 'final drain')
    for (const outcome of await Promise.all(drains)) {
      if (typeof outcome === 'string' && outcome !== 'drain_incomplete') {
        fail(`a drain failed with ${outcome}`)
      }
    }
    if (violations.length > 0) fail(violations.join('; '))
    if ((await journal.entries()).length > 0) fail('journal entries left')
    if (engine.late.length > 0) fail(`late creates never fenced: ${engine.late.map((l) => l.name)}`)
    if (engine.containers.size > 0) fail(`containers left: ${[...engine.containers]}`)
    if (engine.running.size > 0) fail(`containers still running: ${[...engine.running]}`)
    for (const worker of engine.exitedWorkers) {
      if (engine.peers.has(`${worker}-peer`))
        fail(`${worker} exited unready, yet its peer was created`)
    }
    for (const [id, run] of started) {
      if (run.outcome === 'pending') fail(`start ${id} never answered`)
      // TODO(#594): admission is read from the eventual outcome, not checked at the start's boundary.
      const admitted = !['closed', 'docker_recovering'].includes(run.outcome)
      if (admitted && !(await journal.removed(id))) fail(`${id} has no removal record`)
    }
  } finally {
    engine.close()
    await rm(root, { recursive: true, force: true })
    await rm(turnsDir, { recursive: true, force: true })
  }
}

test('keeper invariants hold over random event sequences', { timeout: 600_000 }, async () => {
  const first = Number(process.env.KEEPER_SEQUENCE_SEED || 1)
  for (let seed = first; seed < first + SEEDS; seed += 1) {
    await scenario(seed)
  }
})

test("a journal entry that can't be read at first is retried, not replaced by its run ID", async () => {
  const [{ TurnKeeper }, { Journal }] = await Promise.all([
    import(join(KEEPER_DIR, 'keeper.mjs')),
    import(join(KEEPER_DIR, 'journal.mjs')),
  ])
  const root = await mkdtemp(join(tmpdir(), 'keeper-read-'))
  try {
    const journal = new Journal(join(root, 'state'))
    await journal.prepare()
    const id = '00000000-0000-4000-8000-000000000001'
    const turnDir = join(root, 'turns', id)
    await mkdir(turnDir, { recursive: true })
    const entry = {
      run_id: id,
      kind: 'tools',
      route: 'claude',
      phase: 'running',
      turn_dir: turnDir,
    }
    await journal.write(entry)
    const path = join(root, 'state/journal', `${id}.json`)
    await chmod(path, 0o000)
    const log = []
    const removed = []
    const keeper = new TurnKeeper({
      journal,
      docker: async (args) => {
        if (args[0] === 'rm') removed.push(...args.slice(2))
        return { code: 0, stdout: '', stderr: '' }
      },
      restartDocker: async () => ({ code: 0 }),
      turnsDir: join(root, 'turns'),
      log: (line) => log.push(line.event),
      ownsGuestFiles: false,
    })
    const recovered = keeper.recover()
    const deadline = Date.now() + 5000
    while (!log.includes('journal_read_retry')) {
      if (Date.now() > deadline) assert.fail('the unreadable entry was not retried')
      await delay(10)
    }
    await chmod(path, 0o600)
    await recovered
    assert.deepEqual(removed.sort(), [
      `bench-tool-${id}`,
      `bench-tool-${id}-egress`,
      `bench-tool-${id}-peer`,
    ])
    // The entry as written, not a stand-in: only it names the turn directory.
    await assert.rejects(stat(turnDir), { code: 'ENOENT' })
    assert.ok(await journal.removed(id))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a listing cut at the output cap is no proof of removal, so the removal is retried', async () => {
  const [{ TurnKeeper }, { Journal }] = await Promise.all([
    import(join(KEEPER_DIR, 'keeper.mjs')),
    import(join(KEEPER_DIR, 'journal.mjs')),
  ])
  const root = await mkdtemp(join(tmpdir(), 'keeper-cut-'))
  try {
    const journal = new Journal(join(root, 'state'))
    await journal.prepare()
    const id = '00000000-0000-4000-8000-000000000001'
    await journal.write({ run_id: id, kind: 'tools', route: 'claude', phase: 'running' })
    let listings = 0
    const keeper = new TurnKeeper({
      journal,
      docker: async (args) => {
        if (args[0] !== 'ps') return { code: 0, stdout: '', stderr: '' }
        listings += 1
        // The first listing reached the cap, so the run's container may be past its end.
        return { code: 0, stdout: 'bench-turn-other\n', stderr: '', truncated: listings === 1 }
      },
      restartDocker: async () => ({ code: 0 }),
      turnsDir: join(root, 'turns'),
      ownsGuestFiles: false,
    })
    await keeper.recover()
    assert.equal(listings, 2)
    assert.ok(await journal.removed(id))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

/** The keeper with every worker's socket open at once, for the cases about its removals. */
async function readyKeeper(options) {
  const { TurnKeeper } = await import(join(KEEPER_DIR, 'keeper.mjs'))
  const keeper = new TurnKeeper(options)
  keeper.waitForSocket = async () => {}
  return keeper
}

test("a teardown result from before a restart doesn't start another one", async () => {
  const [{ REMOVAL_DEADLINE_MS }, { Journal }] = await Promise.all([
    import(join(KEEPER_DIR, 'keeper.mjs')),
    import(join(KEEPER_DIR, 'journal.mjs')),
  ])
  const root = await mkdtemp(join(tmpdir(), 'keeper-stale-'))
  const turnsDir = await mkdtemp('/tmp/ks-')
  try {
    let clock = 0
    let restarts = 0
    let heldListing
    const lost = new Set()
    const containers = new Set()
    const keeper = await readyKeeper({
      journal: new Journal(join(root, 'state')),
      docker: async (args) => {
        if (args[0] === 'image') return INSPECTED
        const name = args[args.indexOf('--name') + 1]
        if (args[0] === 'run' || args[0] === 'create') {
          if (lost.has(name)) return { code: null, stdout: '', stderr: 'timed out' }
          containers.add(name)
          return { code: 0, stdout: '', stderr: '' }
        }
        if (args[0] === 'rm') {
          for (const removed of args.slice(2)) containers.delete(removed)
          return { code: 0, stdout: '', stderr: '' }
        }
        // B's first listing is held until the test releases it.
        if (heldListing === undefined) {
          return new Promise((answer) => (heldListing = answer))
        }
        return { code: 0, stdout: [...containers].join('\n') + '\n', stderr: '' }
      },
      restartDocker: async () => {
        restarts += 1
        return { code: 0, stdout: '', stderr: '' }
      },
      turnsDir,
      ownsGuestFiles: false,
      now: () => clock,
    })
    await keeper.recover()
    await writeFile(join(root, 'state/config.json'), JSON.stringify({ digest: DIGEST }))
    await keeper.open(DIGEST)
    const request = (n) => ({
      run_id: `00000000-0000-4000-8000-00000000000${n}`,
      route: 'claude',
      kind: 'tools',
      delivery: 'file',
      guest_dir: join(root, 'guest'),
      image: 'bench-intake-runner:test',
      selector: 'default',
    })
    const settle = () => delay(50)
    // B runs, then is stopped; its first listing hangs while its deadline passes.
    await keeper.start(request(1), { gone: false })
    const stopped = keeper.stop(request(1).run_id)
    while (!heldListing) await settle()
    clock += REMOVAL_DEADLINE_MS + 1000
    // A's create is lost, so Docker restarts once, and that restart finishes.
    lost.add(`bench-tool-${request(2).run_id}-peer`)
    await assert.rejects(keeper.start(request(2), { gone: false }))
    while (restarts < 1 || keeper.dockerRecovery) await settle()
    // C starts on the new engine; then B's listing from before the restart answers, timed out.
    await keeper.start(request(3), { gone: false })
    heldListing({ code: null, stdout: '', stderr: 'timed out' })
    await stopped
    await settle()
    assert.equal(restarts, 1)
    assert.ok(keeper.runs.has(request(3).run_id), 'C still runs')
    await keeper.stop(request(3).run_id)
    // Every removal settles before the state directory goes.
    while (keeper.runs.size > 0) await settle()
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(turnsDir, { recursive: true, force: true })
  }
})

test('a teardown begun during a restart waits for it, so its late result starts no other', async () => {
  const [{ REMOVAL_DEADLINE_MS }, { Journal }] = await Promise.all([
    import(join(KEEPER_DIR, 'keeper.mjs')),
    import(join(KEEPER_DIR, 'journal.mjs')),
  ])
  const root = await mkdtemp(join(tmpdir(), 'keeper-during-'))
  const turnsDir = await mkdtemp('/tmp/ks-')
  try {
    let clock = 0
    let restarts = 0
    let finishRestart
    let heldListing
    let holdListings = true
    const lost = new Set()
    const containers = new Set()
    const keeper = await readyKeeper({
      journal: new Journal(join(root, 'state')),
      docker: async (args) => {
        if (args[0] === 'image') return INSPECTED
        const name = args[args.indexOf('--name') + 1]
        if (args[0] === 'run' || args[0] === 'create') {
          if (lost.has(name)) return { code: null, stdout: '', stderr: 'timed out' }
          containers.add(name)
          return { code: 0, stdout: '', stderr: '' }
        }
        if (args[0] === 'rm') {
          for (const removed of args.slice(2)) containers.delete(removed)
          return { code: 0, stdout: '', stderr: '' }
        }
        if (holdListings) {
          holdListings = false
          return new Promise((answer) => (heldListing = answer))
        }
        return { code: 0, stdout: [...containers].join('\n') + '\n', stderr: '' }
      },
      // The restart takes a while: it returns when the test says.
      restartDocker: () => {
        restarts += 1
        // Only the first restart is held; a second one, the failure this checks for, returns.
        if (restarts > 1) return Promise.resolve({ code: 0, stdout: '', stderr: '' })
        return new Promise(
          (done) => (finishRestart = () => done({ code: 0, stdout: '', stderr: '' })),
        )
      },
      turnsDir,
      ownsGuestFiles: false,
      now: () => clock,
    })
    await keeper.recover()
    await writeFile(join(root, 'state/config.json'), JSON.stringify({ digest: DIGEST }))
    await keeper.open(DIGEST)
    const request = (n) => ({
      run_id: `00000000-0000-4000-8000-00000000000${n}`,
      route: 'claude',
      kind: 'tools',
      delivery: 'file',
      guest_dir: join(root, 'guest'),
      image: 'bench-intake-runner:test',
      selector: 'default',
    })
    const settle = () => delay(50)
    await keeper.start(request(1), { gone: false })
    // A's create is lost: a restart begins and is held.
    lost.add(`bench-tool-${request(2).run_id}-peer`)
    await assert.rejects(keeper.start(request(2), { gone: false }))
    while (!finishRestart) await settle()
    // B is stopped during the restart, and its deadline passes before the restart returns.
    const stopped = keeper.stop(request(1).run_id)
    await settle()
    clock += REMOVAL_DEADLINE_MS + 1000
    finishRestart()
    while (keeper.dockerRecovery) await settle()
    await keeper.start(request(3), { gone: false })
    // B's first listing, issued only after the restart, then answers late, timed out.
    while (!heldListing) await settle()
    heldListing({ code: null, stdout: '', stderr: 'timed out' })
    await stopped
    await settle()
    assert.equal(restarts, 1)
    assert.ok(keeper.runs.has(request(3).run_id), 'C still runs')
    await keeper.stop(request(3).run_id)
    // Every removal settles before the state directory goes.
    while (keeper.runs.size > 0) await settle()
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(turnsDir, { recursive: true, force: true })
  }
})

test('a full disk holds up neither a removal nor the restart for a lost create', async () => {
  const { Journal } = await import(join(KEEPER_DIR, 'journal.mjs'))
  const root = await mkdtemp(join(tmpdir(), 'keeper-full-'))
  const turnsDir = await mkdtemp('/tmp/ks-')
  try {
    let full = false
    let restarts = 0
    const calls = []
    class FillingJournal extends Journal {
      async write(entry) {
        if (full)
          throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
        return super.write(entry)
      }
    }
    const lost = new Set()
    const keeper = await readyKeeper({
      journal: new FillingJournal(join(root, 'state')),
      docker: async (args) => {
        calls.push(args[0])
        if (args[0] === 'image') return INSPECTED
        const name = args[args.indexOf('--name') + 1]
        if (args[0] === 'create' && lost.has(name)) {
          full = true
          return { code: null, stdout: '', stderr: 'timed out' }
        }
        return { code: 0, stdout: '', stderr: '' }
      },
      restartDocker: async () => {
        restarts += 1
        return { code: 0, stdout: '', stderr: '' }
      },
      turnsDir,
      ownsGuestFiles: false,
    })
    await keeper.recover()
    await writeFile(join(root, 'state/config.json'), JSON.stringify({ digest: DIGEST }))
    await keeper.open(DIGEST)
    const request = (n) => ({
      run_id: `00000000-0000-4000-8000-00000000000${n}`,
      route: 'claude',
      kind: 'tools',
      delivery: 'file',
      guest_dir: join(root, 'guest'),
      image: 'bench-intake-runner:test',
      selector: 'default',
    })
    // B runs; then A's create is lost just as the disk fills.
    await keeper.start(request(1), { gone: false })
    lost.add(`bench-tool-${request(2).run_id}-peer`)
    // Not awaited: on a keeper that retries the journal write, this start never answers.
    const refused = keeper.start(request(2), { gone: false }).then(
      () => assert.fail('A started'),
      () => undefined,
    )
    const deadline = Date.now() + 5000
    while (restarts === 0 || !calls.includes('rm')) {
      if (Date.now() > deadline) assert.fail(`restarts ${restarts}, calls ${calls}`)
      await delay(20)
    }
    // Space comes back, and both runs settle with their records.
    full = false
    await refused
    while (keeper.runs.size > 0) await delay(20)
    assert.equal(restarts, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(turnsDir, { recursive: true, force: true })
  }
})
