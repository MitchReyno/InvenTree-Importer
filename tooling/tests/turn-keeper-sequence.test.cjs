// Random sequences of the events a keeper sees (starts, Docker answers, timeouts and late
// registrations, stops, launcher deaths, removal failures, close and drain), from fixed seeds,
// with the keeper's invariants checked after every step. The keeper runs in this process against
// a modelled Docker engine, so events can land between any two of its Docker calls.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { chmod, mkdtemp, rm, writeFile } = require('node:fs/promises')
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

/**
 * The engine as the keeper relies on it (`keeper.mjs`, `docker.mjs`): a create the CLI gave up
 * on may still register its container later, until the engine restarts; `rm -f` removes what
 * exists; `ps` lists what exists; a restart ends every container's process and every create in
 * flight, and keeps the containers.
 */
class Engine {
  constructor(violations, keeper) {
    this.violations = violations
    this.keeper = keeper
    this.containers = new Set()
    this.pending = []
    this.late = []
    this.restarts = 0
    this.rmFailures = 0
  }

  async docker(args) {
    const name = args[args.indexOf('--name') + 1]
    switch (args[0]) {
      case 'create':
        return new Promise((answer) => this.pending.push({ name, answer }))
      case 'rm':
        if (this.rmFailures > 0) {
          this.rmFailures -= 1
          return { code: 1, stdout: '', stderr: 'injected' }
        }
        for (const removed of args.slice(2)) {
          this.containers.delete(removed)
        }
        return { code: 0, stdout: '', stderr: '' }
      case 'ps':
        return { code: 0, stdout: [...this.containers].join('\n') + '\n', stderr: '' }
      default:
        return { code: 2, stdout: '', stderr: `unmodelled ${args[0]}` }
    }
  }

  async restart() {
    for (const run of this.keeper().runs.values()) {
      if (!run.entry.uncertain) {
        this.violations.push(`Docker restarted with ${run.entry.run_id} not uncertain`)
      }
    }
    this.restarts += 1
    for (const create of this.pending.splice(0)) {
      create.answer({ code: 1, stdout: '', stderr: 'engine restarted' })
    }
    this.late = []
    return { code: 0, stdout: '', stderr: '' }
  }
}

async function scenario(seed) {
  const [{ TurnKeeper }, { Journal }] = await Promise.all([
    import(join(KEEPER_DIR, 'keeper.mjs')),
    import(join(KEEPER_DIR, 'journal.mjs')),
  ])
  const root = await mkdtemp(join(tmpdir(), 'keeper-seq-'))
  const violations = []
  const trace = []
  const random = generator(seed)
  const pick = (items) => items[Math.floor(random() * items.length)]
  let keeper
  const engine = new Engine(violations, () => keeper)
  // A run settled while a create it gave up on could still register would leak that container.
  class CheckedJournal extends Journal {
    async settle(runId) {
      if (engine.late.some((late) => late.runId === runId)) {
        violations.push(`${runId} settled before its late create was fenced by a restart`)
      }
      return super.settle(runId)
    }
  }
  const journal = new CheckedJournal(join(root, 'state'))
  keeper = new TurnKeeper({
    journal,
    docker: (args) => engine.docker(args),
    restartDocker: () => engine.restart(),
    turnsDir: join(root, 'turns'),
    ownsGuestFiles: false,
  })
  await keeper.recover()
  await writeFile(join(root, 'state/config.json'), JSON.stringify({ digest: DIGEST }))
  await keeper.open(DIGEST)

  const started = new Map()
  const drains = []
  let next = 1
  const runId = () => `00000000-0000-4000-8000-${String(next++).padStart(12, '0')}`
  const settleTicks = async () => {
    for (let i = 0; i < 4; i += 1) {
      await delay(2)
    }
  }

  const events = {
    start() {
      const id = runId()
      const owner = { gone: false }
      const run = { owner, outcome: 'pending' }
      started.set(id, run)
      keeper
        .start(
          {
            run_id: id,
            route: 'claude',
            kind: 'plain',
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
      return id
    },
    answer() {
      const create = engine.pending.shift()
      if (!create) return 'none'
      engine.containers.add(create.name)
      create.answer({ code: 0, stdout: '', stderr: '' })
      return create.name
    },
    fail() {
      const create = engine.pending.shift()
      if (!create) return 'none'
      create.answer({ code: 1, stdout: '', stderr: 'create failed' })
      return create.name
    },
    timeout() {
      const create = engine.pending.shift()
      if (!create) return 'none'
      const id = create.name.replace(/^bench-turn-/, '')
      engine.late.push({ name: create.name, runId: id })
      create.answer({ code: null, stdout: '', stderr: 'timed out' })
      return create.name
    },
    lateRegistration() {
      const late = engine.late.shift()
      if (!late) return 'none'
      engine.containers.add(late.name)
      return late.name
    },
    stop() {
      const live = [...started].filter(([, run]) => run.outcome === 'attached')
      if (live.length === 0) return 'none'
      const [id] = pick(live)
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
    ['answer', 5],
    ['fail', 1],
    ['timeout', 2],
    ['lateRegistration', 2],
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
      await settleTicks()
      if (violations.length > 0) fail(violations.join('; '))
    }
    // Quiesce: every create answered, every run stopped, then a drain must settle.
    trace.push('-- settle')
    const deadline = Date.now() + 20_000
    while (keeper.runs.size > 0 || engine.pending.length > 0) {
      if (Date.now() > deadline) {
        fail(
          `stuck: runs ${JSON.stringify([...keeper.runs.values()].map((run) => run.entry))}, ` +
            `pending ${engine.pending.length}, restarts ${engine.restarts}`,
        )
      }
      for (const create of engine.pending.splice(0)) {
        engine.containers.add(create.name)
        create.answer({ code: 0, stdout: '', stderr: '' })
      }
      for (const [id] of started) {
        if (keeper.runs.has(id)) keeper.stop(id).catch(() => {})
      }
      await delay(20)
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
    for (const late of engine.late) {
      engine.containers.add(late.name)
    }
    if (engine.late.length > 0) fail(`late creates never fenced: ${engine.late.map((l) => l.name)}`)
    if (engine.containers.size > 0) fail(`containers left: ${[...engine.containers]}`)
    for (const [id, run] of started) {
      if (run.outcome === 'pending') fail(`start ${id} never answered`)
      const admitted = !['closed', 'docker_recovering'].includes(run.outcome)
      if (admitted && !(await journal.removed(id))) fail(`${id} has no removal record`)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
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
