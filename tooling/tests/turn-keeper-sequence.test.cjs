// Random sequences of the events a keeper sees, from fixed seeds, with its invariants checked after
// every step. The keeper and its journal run in this process against a modelled Docker engine, so
// an event can land between any two of the keeper's Docker calls, including within a tool launch.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { chmod, mkdtemp, rm, writeFile } = require('node:fs/promises')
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

/**
 * The engine as the keeper relies on it (`keeper.mjs`, `docker.mjs`):
 * - `create` and `run -d` answer when the test says; a call the CLI gave up on (code null) may
 *   still register its container later, until the engine restarts;
 * - a started tool worker opens its socket under the run's `rpc` directory (`waitForSocket`);
 * - while stalled, `rm` and `ps` time out (code null);
 * - `rm -f` removes what exists and `ps` lists what exists;
 * - a restart unstalls it, fails every call in flight and ends every container's process, so every
 *   attached launcher exits; the containers themselves remain.
 */
class Engine {
  constructor({ violations, keeper, onRestart }) {
    this.violations = violations
    this.keeper = keeper
    this.onRestart = onRestart
    this.containers = new Set()
    this.pending = []
    this.late = []
    this.sockets = []
    this.stalled = false
    this.restarts = 0
    this.rmFailures = 0
  }

  async docker(args) {
    switch (args[0]) {
      case 'create':
      case 'run':
        return new Promise((answer) =>
          this.pending.push({ name: args[args.indexOf('--name') + 1], args, answer }),
        )
      case 'rm':
        if (this.stalled) return { code: null, stdout: '', stderr: 'stalled' }
        if (this.rmFailures > 0) {
          this.rmFailures -= 1
          return { code: 1, stdout: '', stderr: 'injected' }
        }
        for (const removed of args.slice(2)) this.containers.delete(removed)
        return ok()
      case 'ps':
        if (this.stalled) return { code: null, stdout: '', stderr: 'stalled' }
        return ok([...this.containers].join('\n') + '\n')
      default:
        return { code: 2, stdout: '', stderr: `unmodelled ${args[0]}` }
    }
  }

  take(index) {
    return this.pending.splice(index, 1)[0]
  }

  async succeed(create) {
    this.containers.add(create.name)
    const rpc = create.args.find((arg) => arg.endsWith(':/run/turn'))
    if (create.args.includes('dist/guest/tool-worker.mjs') && rpc) {
      const server = createServer()
      this.sockets.push(server)
      await new Promise((listening) =>
        server.listen(join(rpc.split(':')[0], 'worker.sock'), listening),
      )
    }
    create.answer(ok())
  }

  async restart() {
    if (![...this.keeper().runs.values()].some((run) => run.entry.uncertain)) {
      this.violations.push('Docker restarted with no uncertain create')
    }
    this.restarts += 1
    this.stalled = false
    this.late = []
    for (const create of this.pending.splice(0)) {
      create.answer({ code: 1, stdout: '', stderr: 'engine restarted' })
    }
    this.onRestart()
    return ok()
  }

  close() {
    for (const server of this.sockets) server.close()
  }
}

async function scenario(seed) {
  const [{ TurnKeeper }, { Journal }] = await Promise.all([
    import(join(KEEPER_DIR, 'keeper.mjs')),
    import(join(KEEPER_DIR, 'journal.mjs')),
  ])
  const root = await mkdtemp(join(tmpdir(), 'keeper-seq-'))
  // Short, so a worker socket's path stays within the Unix limit.
  const turnsDir = await mkdtemp('/tmp/ks-')
  const violations = []
  const trace = []
  const random = generator(seed)
  const pick = (items) => items[Math.floor(random() * items.length)]
  const started = new Map()
  let keeper
  const engine = new Engine({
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
      if (engine.late.some((late) => late.runId === runId)) {
        violations.push(`${runId} settled before its late create was fenced by a restart`)
      }
      return super.settle(runId)
    }
  }
  // Retries every few milliseconds rather than backing off to seconds; the schedule is all it changes.
  class QuickKeeper extends TurnKeeper {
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
  const pendingIndex = () => Math.floor(random() * engine.pending.length)
  // The CLI gives up; the engine may still register the container until it restarts.
  const timeOut = (create) => {
    engine.late.push({ name: create.name, runId: create.name.match(/[0-9a-f-]{36}/)[0] })
    create.answer({ code: null, stdout: '', stderr: 'timed out' })
  }

  const events = {
    start() {
      const id = runId()
      const owner = { gone: false }
      const run = { owner, outcome: 'pending', kind: random() < 0.4 ? 'tools' : 'plain' }
      started.set(id, run)
      keeper
        .start(
          {
            run_id: id,
            route: 'claude',
            kind: run.kind,
            delivery: 'file',
            guest_dir: join(root, 'guest'),
            image: 'bench-intake-runner:test',
          },
          owner,
        )
        .then(
          () => (run.outcome = 'attached'),
          (error) => (run.outcome = error.code ?? error.message),
        )
      return `${id} ${run.kind}`
    },
    async answer() {
      if (engine.pending.length === 0) return 'none'
      const create = engine.take(pendingIndex())
      await engine.succeed(create)
      return create.name
    },
    fail() {
      if (engine.pending.length === 0) return 'none'
      const create = engine.take(pendingIndex())
      create.answer({ code: 1, stdout: '', stderr: 'create failed' })
      return create.name
    },
    timeout() {
      if (engine.pending.length === 0) return 'none'
      const create = engine.take(pendingIndex())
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
      const live = [...started.keys()].filter((id) => !settled(id))
      if (live.length === 0) return 'none'
      const id = pick(live)
      keeper.stop(id).catch((error) => violations.push(`stop ${id}: ${error.message}`))
      return id
    },
    ownerGone() {
      const owned = [...started].filter(([, run]) => !run.owner.gone)
      if (owned.length === 0) return 'none'
      const [id, run] = pick(owned)
      keeper.ownerGone(run.owner)
      return id
    },
    rmFailure() {
      engine.rmFailures += 1
      return 'next rm fails'
    },
    async closeAndDrain() {
      await keeper.close()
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
    for (let step = 0; step < STEPS; step += 1) {
      const name = choose()
      trace.push(`${name} ${await events[name]()}`)
      await delay(3)
      if (violations.length > 0) fail(violations.join('; '))
    }
    // Every launcher exits without a stop, so each run must settle through its owner's departure
    // alone. A stalled engine stays stalled while a restart is due: its pending creates time out,
    // and only the keeper's restart can unstall it. With no restart due, it recovers on its own.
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
      if (!engine.stalled) {
        while (engine.pending.length > 0) await engine.succeed(engine.take(0))
      } else if (engine.pending.length > 0) {
        while (engine.pending.length > 0) timeOut(engine.take(0))
      } else if (![...keeper.runs.values()].some((run) => run.entry.uncertain)) {
        engine.stalled = false
      }
      await delay(10)
    }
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
    for (const [id, run] of started) {
      if (run.outcome === 'pending') fail(`start ${id} never answered`)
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
    const entry = { run_id: id, kind: 'plain', route: 'claude', phase: 'running' }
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
    // The entry as written, not a stand-in: its kind alone names the containers removed.
    assert.deepEqual(removed, [`bench-turn-${id}`])
    assert.ok(await journal.removed(id))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
